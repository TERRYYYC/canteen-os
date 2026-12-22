import { boundedBytes } from './bounded-body.js';
import type { Ctx } from './context.js';
import { fail } from './http.js';

export const KB_URL=/^http:\/\/127\.0\.0\.1:(?:4390|4391|4392)\/?$/;

export async function readKnowledge(ctx:Ctx,path:string,signal?:AbortSignal):Promise<unknown>{
  const configured=ctx.env.KNOWLEDGE_BASE_URL;
  if(typeof configured!=='string'||!KB_URL.test(configured))throw fail('not_configured',{message:'菜谱知识库尚未连接'});
  const controller = new AbortController();
  const timer = signal ? undefined : setTimeout(() => controller.abort(), 10000);
  signal ??= controller.signal;
  try{
    if (signal.aborted) throw fail('upstream_error');
    const send=ctx.env.__knowledgeFetch??fetch;
    const response=await send(`${configured.replace(/\/$/,'')}/api/v1${path}`,{method:'GET',headers:{'X-KB-Client':'web'},redirect:'manual',signal});
    if(response.status===404)throw fail('not_found');
    if(response.status!==200||!/^application\/json(?:;|$)/i.test(response.headers.get('Content-Type')??''))throw fail('upstream_error',{message:'菜谱知识库未返回完整的审核资料'});
    const bytes=await boundedBytes(response.body,2*1024*1024,signal);
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  }catch(error){
    if(error instanceof Error&&error.name==='HttpError')throw error;
    throw fail('upstream_error',{message:'菜谱知识库暂时无法读取审核版本'});
  }finally{clearTimeout(timer);}
}
