import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './config.mjs';

// Keep business commits in their own repository without a remote. The projection
// builder reads immutable objects, so a working copy of those files is unnecessary.
export class LocalRepository {
  branch = 'main';
  repo = 'local/canteen';

  constructor(directory, site) {
    this.directory = directory;
    this.site = site;
    this.root = join(directory, 'repository');
    this.output = join(directory, 'published');
    this.history = join(directory, 'publications.json');
    mkdirSync(directory, {recursive:true, mode:0o700});
    if (!existsSync(this.root)) {
      const stage = mkdtempSync(join(directory, '.repository-'));
      try {
        execFileSync('git', ['init', '-q', '-b', this.branch, stage]);
        execFileSync('git', ['-C', stage, 'fetch', '--quiet', '--no-tags', '--', REPO_ROOT, 'HEAD']);
        execFileSync('git', ['-C', stage, 'update-ref', 'refs/heads/main', 'FETCH_HEAD']);
        renameSync(stage, this.root);
      } finally { rmSync(stage, {recursive:true, force:true}); }
    }
    this.current = join(directory, 'current');
    // Migrate an existing local projection without publishing later drafts.
    if (!existsSync(this.current) && existsSync(join(this.output,'build.json'))) symlinkSync('published',this.current);
    if (!existsSync(this.current)) this.build(this.getHeadSha());
    this.output = this.current;
  }

  git(args, options = {}) {
    return execFileSync('git', ['-C', this.root, ...args], {
      encoding:'utf8', stdio:['pipe','pipe','pipe'], maxBuffer:32*1024*1024, ...options,
    });
  }

  getHeadSha() { return this.git(['rev-parse', 'HEAD']).trim(); }

  getCommit(ref) {
    const [sha, treeSha, authoredAt, message] = this.git(['show', '-s', '--format=%H%x00%T%x00%aI%x00%B', ref, '--']).trimEnd().split('\0');
    return {sha, treeSha, authoredAt, message};
  }

  resolveCommit(ref) {
    if (!/^[a-f0-9]{7,40}$/i.test(ref)) return null;
    try { return this.getCommit(ref); } catch { return null; }
  }

  getTree(ref, recursive) {
    const rows = this.git(['ls-tree', '-zl', ...(recursive ? ['-r'] : []), ref]);
    return rows.split('\0').filter(Boolean).map(row => {
      const tab = row.indexOf('\t');
      const [mode, type, sha, size] = row.slice(0,tab).trim().split(/\s+/);
      return {mode, type, sha, path:row.slice(tab+1), ...(type === 'blob' ? {size:Number(size)} : {})};
    });
  }

  getBlobBytes(sha) { return this.git(['cat-file', 'blob', sha], {encoding:'buffer'}); }
  getBlobText(sha) { return this.getBlobBytes(sha).toString('utf8'); }
  getFile(path, ref) {
    const entry = this.git(['ls-tree', '-z', ref, '--', path]);
    if (!entry) return null;
    const sha = entry.split('\t')[0].split(' ')[2];
    return {sha, text:this.getBlobText(sha)};
  }
  isAncestor(base, head) {
    try { this.git(['merge-base', '--is-ancestor', base, head]); return true; }
    catch (error) { if (error.status === 1) return false; throw error; }
  }
  getCommitFiles(sha) {
    return this.git(['diff-tree', '-z', '--root', '--no-commit-id', '--name-only', '-r', sha]).split('\0').filter(Boolean);
  }
  compare(base, head) {
    return this.git(['rev-list', '--reverse', base+'..'+head, '--']).trim().split(/\s+/).filter(Boolean).map(ref => this.getCommit(ref));
  }
  // What each path was at each of a batch of commits, each commit asked only for the paths named for it: the blob's sha, or
  // null where that commit has no such file.
  // Only a regular file (mode 100644) counts, as everywhere the repository is read; a link, an executable or a
  // submodule at that path is null. A commit outside the history of ref is left out. One listing gives reachability and
  // every root tree; the trees below are read one level per git call, so the number of calls does not grow with the
  // commits asked about. Reading each commit on its own (ls-tree, merge-base) costs a process per commit, which is more
  // than a minute for a few thousand records.
  filesAt(ref, wanted) {
    const history = new Map(this.git(['log', '--format=%H%x09%T', ref, '--']).trim().split('\n').map(row => row.split('\t')));
    const result = new Map();
    let level = [];
    // Each commit asks only for the paths named for it: the pairs followed are the ones asked about, never every commit
    // against every path. Crossing them costs memory the local Worker does not have at the supported size (21,000 commits
    // and 1,800 dishes are 37.8 million pairs).
    for (const [sha, paths] of wanted) {
      if (!/^[0-9a-f]{40}$/.test(sha) || !history.has(sha)) continue;
      result.set(sha, new Map());
      for (const path of new Set(paths)) level.push({sha, path, tree:history.get(sha)});
    }
    const trees = new Map();
    for (let depth = 0; level.length; depth++) {
      const unread = [...new Set(level.map(item => item.tree).filter(tree => !trees.has(tree)))];
      if (unread.length) this.readTrees(unread, trees);
      const next = [];
      for (const {sha, path, tree} of level) {
        const names = path.split('/'), entry = trees.get(tree).get(names[depth]), last = names.length === depth + 1;
        if (!entry || (last ? entry.mode !== '100644' : entry.type !== 'tree')) result.get(sha).set(path, null);
        else if (last) result.get(sha).set(path, entry.sha);
        else next.push({sha, path, tree:entry.sha});
      }
      level = next;
    }
    return result;
  }
  // Several tree objects in one git call. `cat-file --batch` answers each requested sha with "<sha> <type> <size>", the
  // object's bytes and a newline; a tree is "<mode> <name>\0<20 raw bytes of the sha>" repeated.
  readTrees(shas, trees) {
    const out = this.git(['cat-file', '--batch'], {encoding:'buffer', input:Buffer.from(shas.join('\n')+'\n'), maxBuffer:256*1024*1024});
    let at = 0;
    for (const sha of shas) {
      const end = out.indexOf(10, at), [, type, size] = out.subarray(at, end).toString('utf8').split(' ');
      at = end + 1;
      const body = type === 'tree' ? out.subarray(at, at + Number(size)) : null;
      if (type !== 'missing') at += Number(size) + 1;
      const entries = new Map();
      for (let i = 0; body && i < body.length;) {
        const space = body.indexOf(32, i), stop = body.indexOf(0, space);
        const mode = body.subarray(i, space).toString('utf8');
        entries.set(body.subarray(space + 1, stop).toString('utf8'), {mode, type:mode === '40000' ? 'tree' : mode === '160000' ? 'commit' : 'blob', sha:body.subarray(stop + 1, stop + 21).toString('hex')});
        i = stop + 21;
      }
      trees.set(sha, entries);
    }
  }
  createBlob(content, encoding = 'utf-8') {
    return this.git(['hash-object','-w','--stdin'], {input:Buffer.from(content,encoding)}).trim();
  }
  createTree(base, entries) {
    const scratch = mkdtempSync(join(this.directory,'.index-'));
    const opts = {env:{...process.env,GIT_INDEX_FILE:join(scratch,'index')}};
    try {
      this.git(base ? ['read-tree', base] : ['read-tree','--empty'], opts);
      const records = entries.map(e => (e.sha ? e.mode+' '+e.sha : '0 '+'0'.repeat(40))+'\t'+e.path+'\0');
      this.git(['update-index','-z','--index-info'], {...opts,input:records.join('')});
      return this.git(['write-tree'],opts).trim();
    } finally { rmSync(scratch,{recursive:true,force:true}); }
  }
  createCommit(message, tree, parents) {
    return this.git(['-c','user.name=CanteenOS','-c','user.email=canteen@localhost','commit-tree',tree,...parents.flatMap(p=>['-p',p]),'-F','-'],{input:message}).trim();
  }
  updateRef(sha) {
    const parent = this.git(['rev-parse',sha+'^']).trim();
    try { this.git(['update-ref','refs/heads/main',sha,parent]); return true; }
    catch (error) { if (this.getHeadSha() !== parent) return false; throw error; }
  }

  build(sha) {
    const releases = join(this.directory,'releases');
    mkdirSync(releases,{recursive:true,mode:0o700});
    const stage = mkdtempSync(join(releases,'release-'));
    let stageName = 'build';
    try {
      const data = join(stage,'data');
      execFileSync(process.execPath,[join(REPO_ROOT,'scripts/build-data.mjs'),'--target','team-meals','--root',this.root,'--revision',sha,'--out',data],{stdio:['ignore','pipe','pipe']});
      stageName = 'deploy';
      const next = join(stage,'current');
      symlinkSync(data,next);
      renameSync(next,this.current);
    } catch (error) {
      rmSync(stage,{recursive:true,force:true});
      error.localStage = stageName;
      throw error;
    }
  }

  listRuns(_workflow, query = '') {
    const runs = existsSync(this.history) ? JSON.parse(readFileSync(this.history, 'utf8')) : [];
    const limit = Number(new URLSearchParams(query).get('per_page'));
    return limit > 0 ? runs.slice(0, limit) : runs;
  }
  getRun(id) { return this.listRuns().find(run=>run.id === id) ?? null; }
  listRunJobs(id) {
    const run = this.getRun(id);
    if (!run) return [];
    const buildFailed = run.conclusion !== 'success' && run.failedStage !== 'deploy';
    const stages = [
      ['Validate local projection inputs', buildFailed ? 'skipped' : 'success'],
      ['Translate local menu', 'skipped'],
      ['Build local menu projection', buildFailed ? 'failure' : 'success'],
      ['Activate local menu projection', buildFailed ? 'skipped' : run.conclusion],
    ];
    return [{name:'本机发布', steps:stages.map(([name,conclusion])=>({
      name, conclusion, status:'completed', startedAt:run.runStartedAt, completedAt:run.completedAt,
    }))}];
  }

  dispatchWorkflow(_workflow, branch, inputs) {
    if (branch !== this.branch) throw new Error('Unknown local branch');
    const runs = this.listRuns();
    const sha = this.getHeadSha();
    const started = new Date().toISOString();
    let conclusion = 'success';
    let failedStage;
    try { this.build(sha); } catch (error) { conclusion = 'failure'; failedStage = error.localStage ?? 'build'; }
    const run = {id:(runs[0]?.id ?? 0)+1, name:'publish · '+inputs.request_id, status:'completed',
      conclusion, failedStage, htmlUrl:this.site+'/#/menu', headSha:sha, createdAt:started, runStartedAt:started, completedAt:new Date().toISOString()};
    const scratch = this.history+'.tmp';
    writeFileSync(scratch, JSON.stringify([run,...runs]), {mode:0o600});
    renameSync(scratch,this.history);
  }
}
