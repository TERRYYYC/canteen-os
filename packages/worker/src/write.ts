/**
 * 写入语义（契约 §3.1 内容幂等 / §3.2 并发 / ADR-0007 §2 commit 形状）。
 *
 * 一次写入的完整链路：
 *   读 ref → 读目标文件 → If-Match 文件级冲突检查 → 内容幂等检查
 *   → createBlob → createTree(base_tree) → createCommit(parent=当时的 HEAD) → updateRef(非 force)
 *
 * 两层并发（§3.2）：
 *   文件级（If-Match 对不上）→ 立即 409，**不重试**（重试会覆盖别人的改动）
 *   ref 级（updateRef 不是快进）→ **重读一次并重试一次**（ADR-0007 §2 逐字），仍冲突 → 409
 *
 * 幂等命中时**一次写 API 都不调**（T-21）。
 */
import type { WritePrecondition } from "./preconditions.js";
import { checkPrecondition } from "./preconditions.js";
import type { FileContent } from "./github.js";
import type { Repository } from "./github.js";
import { bytesToBase64, commitMessage } from "./github.js";
import { gitBlobSha } from "./gitsha.js";
import { fail } from "./http.js";
import type { Role } from "./types.js";
import type { Technique } from '@canteenos/core';
import { stableSerialize } from './serialize.js';
import { validateEntity } from './validate.js';

export const SKIP_CI = "[skip ci]";

export interface CommitFileParams {
  path: string;
  bytes: Uint8Array;
  /** 首行人话。入参是「目标文件此刻是否存在」，用来分「新增」还是「更新」。 */
  subject: (exists: boolean) => string;
  role: Role;
  /** 进 X-CanteenOS-Endpoint trailer 的具体端点，如 "POST /plan/week-43"。 */
  endpoint: string;
  ifMatch: string | null;
  precondition?: WritePrecondition;
  /**
   * Runs on every attempt, before idempotence and any write; all reads use this head.
   * May return the bytes to write instead of `bytes`, computed from what is stored at this head.
   */
  verify?: (head: string, current: FileContent | null) => Promise<void | Uint8Array>;
  /** 写入 commit 带 [skip ci]（ADR-0007 §3）；只有 publish 的触发 commit 不带。 */
  skipCi?: boolean;
}

export interface CommitFileResult {
  commit: string;
  blobSha: string;
  unchanged: boolean;
  /** ref 级重试次数（0 或 1）。T-24 断言用。 */
  refRetries: number;
}

export async function commitSingleFile(
  gh: Repository,
  params: CommitFileParams,
): Promise<CommitFileResult> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const head = await gh.getHeadSha();
    const current = await gh.getFile(params.path, head);

    if (params.precondition) checkPrecondition(params.precondition, current);

    // 文件级冲突：立即 409，不重试。
    if (params.ifMatch !== null && current?.sha !== params.ifMatch) {
      throw fail("conflict");
    }

    const verified = await params.verify?.(head, current);
    const bytes = verified ?? params.bytes;
    const nextBlobSha = await gitBlobSha(bytes);
    const base64 = bytesToBase64(bytes);

    // 内容幂等：逐字节相同 → 不产生 commit，一次写 API 都不调。
    if (current && current.sha === nextBlobSha) {
      return { commit: head, blobSha: current.sha, unchanged: true, refRetries: attempt };
    }

    const blobSha = await gh.createBlob(base64, "base64");
    const baseCommit = await gh.getCommit(head);
    const treeSha = await gh.createTree(baseCommit.treeSha, [
      { path: params.path, mode: "100644", type: "blob", sha: blobSha },
    ]);
    const subject = params.subject(current !== null);
    const line = params.skipCi === false ? subject : `${subject} ${SKIP_CI}`;
    const commitSha = await gh.createCommit(
      commitMessage(line, params.role, params.endpoint),
      treeSha,
      [head],
    );

    if (await gh.updateRef(commitSha)) {
      return { commit: commitSha, blobSha, unchanged: false, refRetries: attempt };
    }
    // 不是快进：别人抢先推了 main。重读一次并重试一次。
  }

  throw fail("conflict");
}

/** A materialized KB revision is one immutable tree change, never N separate saves. */
export async function commitImmutableFiles(
  gh: Repository,
  files: { path: string; bytes: Uint8Array }[],
  { subject, role, endpoint, techniques=[], beforeWrite, dryRun=false, firstPack }: {
    subject: string; role: Role; endpoint: string; techniques?: Technique[]; beforeWrite?: (head:string) => Promise<void>; dryRun?: boolean;
    firstPack?: { dishRef: string; load: () => Promise<Uint8Array | null> };
  },
): Promise<{ commit: string; unchanged: boolean; missing?: number }> {
  if(!files.length)throw fail('invalid_source');
  const unique=new Map<string,{path:string;bytes:Uint8Array;sha:string}>();
  for(const file of files){
    const sha=await gitBlobSha(file.bytes),old=unique.get(file.path);
    if(old&&old.sha!==sha)throw fail('invalid_source',{message:'同一快照路径不能包含不同内容'});
    unique.set(file.path,{...file,sha});
  }
  const expected=[...unique.values()];
  for(let attempt=0;attempt<2;attempt++){
    const head=await gh.getHeadSha();
    const current=await Promise.all(expected.map(f=>gh.getFile(f.path,head)));
    if(current.some((file,index)=>file&&file.sha!==expected[index]!.sha))throw fail('conflict',{message:'此菜谱版本已写入不同内容，不能覆盖固定快照'});
    const missing=expected.filter((_file,index)=>!current[index]);
    if(techniques.length){
      if(unique.has('data/techniques.json'))throw fail('invalid_source');
      const existing=await gh.getFile('data/techniques.json',head);
      let dictionary:Technique[];
      try{dictionary=existing?JSON.parse(existing.text):[];}catch{throw fail('invalid_source');}
      if(!validateEntity('techniques',dictionary).valid||new Set(dictionary.map(t=>t.id)).size!==dictionary.length)throw fail('invalid_source');
      let appended=false;
      for(const technique of techniques){
        const old=dictionary.find(t=>t.id===technique.id);
        if(old){if(stableSerialize(old)!==stableSerialize(technique))throw fail('conflict');}
        else{dictionary.push(technique);appended=true;}
      }
      if(!validateEntity('techniques',dictionary).valid)throw fail('invalid_source');
      if(appended){const bytes=new TextEncoder().encode(stableSerialize(dictionary));missing.push({path:'data/techniques.json',bytes,sha:await gitBlobSha(bytes)});}
    }
    if(!missing.length)return {commit:head,unchanged:true};
    // A replaceable display pack is never compared as an immutable dependency. On every ref retry
    // check that both paths are absent at this same head; never refresh or repair a pack here.
    let pack: { path: string; bytes: Uint8Array } | undefined;
    if (!dryRun && firstPack && missing.some(file => file.path === `data/dishes/${firstPack.dishRef}.json`)) {
      const path = `data/translations/${firstPack.dishRef}.json`;
      try {
        if (!(await gh.getFile(path, head))) {
          const bytes = await firstPack.load();
          if (bytes) pack = { path, bytes };
        }
      } catch { /* An unavailable translation cannot block fixing the original recipe. */ }
    }
    // Complete identical history can replay. Every new/repair write, including a CAS retry, needs current eligibility,
    // judged against the same head the write is based on.
    await beforeWrite?.(head);
    // A dry run stops here: the same comparison and the same pre-write checks, nothing written.
    if(dryRun)return {commit:head,unchanged:false,missing:missing.length};
    const entries=[];
    for(const file of missing){
      entries.push({path:file.path,mode:'100644',type:'blob',sha:await gh.createBlob(bytesToBase64(file.bytes),'base64')});
    }
    if (pack) {
      try {
        entries.push({ path: pack.path, mode: '100644', type: 'blob', sha: await gh.createBlob(bytesToBase64(pack.bytes), 'base64') });
      } catch { /* The normal translation refresh can add the pack later. */ }
    }
    const base=await gh.getCommit(head);
    const tree=await gh.createTree(base.treeSha,entries);
    const commit=await gh.createCommit(commitMessage(`${subject} ${SKIP_CI}`,role,endpoint),tree,[head]);
    if(await gh.updateRef(commit))return {commit,unchanged:false};
  }
  throw fail('conflict');
}

/**
 * Generated, replaceable files (ADR-0013 translation packs) in one commit: each file is created, replaced or removed
 * only if it still has the blob seen when the change was computed; anything else is a 409, never an overwrite.
 */
export async function commitFileSet(
  gh: Repository,
  files: { path: string; bytes: Uint8Array | null; expectedSha: string | null }[],
  { subject, role, endpoint }: { subject: string; role: Role; endpoint: string },
): Promise<{ commit: string }> {
  if (!files.length || new Set(files.map(f => f.path)).size !== files.length) throw fail('invalid_source');
  for (let attempt = 0; attempt < 2; attempt++) {
    const head = await gh.getHeadSha();
    const current = await Promise.all(files.map(f => gh.getFile(f.path, head)));
    if (current.some((file, index) => (file?.sha ?? null) !== files[index]!.expectedSha)) throw fail('conflict');
    const entries = [];
    for (const file of files) {
      entries.push({ path: file.path, mode: '100644', type: 'blob', sha: file.bytes ? await gh.createBlob(bytesToBase64(file.bytes), 'base64') : null });
    }
    const base = await gh.getCommit(head);
    const tree = await gh.createTree(base.treeSha, entries);
    const commit = await gh.createCommit(commitMessage(`${subject} ${SKIP_CI}`, role, endpoint), tree, [head]);
    if (await gh.updateRef(commit)) return { commit };
  }
  throw fail('conflict');
}
