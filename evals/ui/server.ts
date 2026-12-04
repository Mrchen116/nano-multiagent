import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {readFile,mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {extname,join,resolve,sep,basename} from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {root,catalog,type Suite} from './catalog.js';
import {loadHaloCaseDetail,loadHaloRunIndex,type HaloRunIndex} from './halo-run.js';

export interface ArchiveReader {sessions:Array<{sessionId:string;title:string;stage:string}>;request(input:Record<string,unknown>):Promise<unknown>;close():Promise<void>}
const mime:Record<string,string>={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.csv':'text/csv; charset=utf-8','.jpg':'image/jpeg','.woff2':'font/woff2','.woff':'font/woff','.ttf':'font/ttf'};
export async function startViewer(options:{
  suites:Suite[];
  archive?:ArchiveReader;
  haloRun?:HaloRunIndex;
  openBundleArchive?:(archiveDir:string)=>Promise<ArchiveReader>;
  report?:string;
  statePath?:string;
}) {
  const token=randomUUID();
  let activeBundle:{key:string;reader:ArchiveReader}|null=null;
  let bundleQueue:Promise<void>=Promise.resolve();
  const resolveArchive=async(archiveKey:unknown):Promise<ArchiveReader>=>{
    if(typeof archiveKey==='string'&&archiveKey&&options.haloRun&&options.openBundleArchive){
      const dir=options.haloRun.archiveDirs[archiveKey];
      if(!dir)throw new Error('Unknown HALO archive key');
      if(activeBundle?.key===archiveKey)return activeBundle.reader;
      let resolved!:ArchiveReader;
      const run=async()=>{
        if(activeBundle?.key===archiveKey){resolved=activeBundle.reader;return}
        if(activeBundle){const prev=activeBundle;activeBundle=null;await prev.reader.close().catch(()=>{})}
        const reader=await options.openBundleArchive!(dir);
        activeBundle={key:archiveKey,reader};
        resolved=reader;
      };
      bundleQueue=bundleQueue.then(run,run);
      await bundleQueue;
      return resolved;
    }
    if(options.archive)return options.archive;
    throw new Error('No trajectory archive attached');
  };

  const server=createServer(async(req,res)=>{
    const json=(status:number,value:unknown)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value))};
    const file=async(base:string,name:string,cors=false)=>{
      const path=resolve(base,name);if(!path.startsWith(resolve(base)+sep))throw new Error('Invalid asset');
      const bytes=await readFile(path);res.writeHead(200,{'Content-Type':mime[extname(path)]??'application/octet-stream',...(cors?{'Access-Control-Allow-Origin':'*'}:{})});res.end(bytes);
    };
    try {
      const parsedUrl=new URL(req.url!,'http://localhost');
      const path=parsedUrl.pathname;
      if(path.startsWith('/trajectory/')){await file(join(root,'packages/dsh-trajectory-viewer/dist'),decodeURIComponent(path.slice(12))||'index.html',true);return}
      const assets=['app.js','native.js','dag.js','dag.css','halo.js','halo.css'];
      const asset=path.split('/').at(-1);
      if(path===`/${token}/`||(path.startsWith(`/${token}/`)&&assets.includes(asset!))){await file(join(root,'evals/ui'),path===`/${token}/`?'index.html':asset!);return}
      if(req.headers['x-viewer-token']!==token){json(403,{error:'Local viewer capability required'});return}
      if(path==='/api/catalog'){json(200,{suites:options.suites});return}
      if(path==='/api/halo/index'&&options.haloRun){
        json(200,{runName:options.haloRun.runName,summary:options.haloRun.summary,domains:options.haloRun.domains,scenarios:options.haloRun.scenarios});
        return;
      }
      if(path==='/api/halo/case'&&options.haloRun){
        const inst=parsedUrl.searchParams.get('instance')??'';
        const scen=parsedUrl.searchParams.get('scenario')??'';
        if(!options.haloRun.scenarios.some(s=>s.instance===inst&&s.scenario===scen))throw new Error('Unknown HALO scenario');
        json(200,await loadHaloCaseDetail(options.haloRun.runDir,inst,scen));
        return;
      }
      if(path==='/api/reference') {
        const name=parsedUrl.searchParams.get('name');
        if(!options.suites.flatMap(s=>s.cases).some(c=>c.reference===name))throw new Error('Unknown reference');
        await file(join(root,'evals/intelligent-ui/assets'),name!);return;
      }
      if(path==='/api/attachment') {
        const name=parsedUrl.searchParams.get('name');
        if(!options.suites.flatMap(s=>s.cases).some(c=>[...(c.attachments??[]),...(c.workspaceFiles??[])].includes(name!)))throw new Error('Unknown attachment');
        await file(join(root,'evals/intelligent-ui/assets'),name!);return;
      }
      if(path==='/api/report'){json(200,{text:options.report??'当前只建档 case，尚未启动正式评测。'});return}
      if(path==='/api/trajectory'&&req.method==='POST'){
        let body='';for await(const chunk of req){body+=chunk;if(body.length>65536)throw new Error('Request too large')}
        const payload=JSON.parse(body) as Record<string,unknown>;
        const reader=await resolveArchive(payload.archiveKey);
        const {archiveKey: _ignored, ...forward}=payload;
        json(200,await reader.request(forward));return;
      }
      json(404,{error:'Not found'});
    }catch(error){json(400,{error:String(error)})}
  });
  await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  const url=`http://127.0.0.1:${(server.address() as {port:number}).port}/${token}/`;
  if(options.statePath)await writeFile(options.statePath,JSON.stringify({pid:process.pid,url},null,2));
  return {url,server,async close(){
    server.closeAllConnections();
    await new Promise<void>(done=>server.close(()=>done()));
    if(activeBundle){const prev=activeBundle;activeBundle=null;await prev.reader.close().catch(()=>{})}
    await options.archive?.close();
  }};
}
export async function main(args:string[]) {
  const {values}=parseArgs({args,options:{'memory-archive':{type:'string'},'ui-evidence':{type:'string'},'coord-run':{type:'string'},'halo-run':{type:'string'},output:{type:'string'},help:{type:'boolean'}}});
  if(values.help){console.log('pnpm eval-ui [--halo-run HALO_RUN_DIR] [--memory-archive EXPERIMENT_DIR] [--ui-evidence LINKS.json] [--coord-run COORD_DIR] [--output NEW_DIR]\nOnly reads cases and archived evidence; no evaluation/model execution.');return}
  const output=resolve(values.output??join(root,'output/eval-ui'));await mkdir(output,{recursive:true});
  const suites=await catalog(values['ui-evidence'],values['coord-run']);let archive:ArchiveReader|undefined;let report:string|undefined;
  let haloRun:HaloRunIndex|undefined;
  let openBundleArchive:((archiveDir:string)=>Promise<ArchiveReader>)|undefined;
  const bundleScratches:string[]=[];
  if(values['halo-run']){
    haloRun=await loadHaloRunIndex(resolve(values['halo-run']));
    report=haloRun.reportMd||report;
    suites.unshift({
      id:'halo-continuous',
      title:'HALO 连续评测',
      description:'T1 冷启动 · T2 连续跨天场景 · T3 长期记忆漂移与反事实探针',
      cases:[{
        id:'halo-workbench',
        title:`${haloRun.runName} (${haloRun.scenarios.length} 场景)`,
        haloRun:true,
        stages:[],
        notice:'只读连续评测观测台：展示真实类 IM 对话、外部事件流、工具查证、过夜 Dreaming、MEMORY.md Diff、五维裁判诊断，并支持按需钻取原生 Agent Work 轨迹。',
      } as Suite['cases'][number]],
    });
    openBundleArchive=async(archiveDir:string)=>{
      const scratch=await mkdtemp(join(output,'halo-archive-'));
      bundleScratches.push(scratch);
      const {EvaluationArchive}=await import('@nano/node/evaluation-archive');
      return EvaluationArchive.openBundle(archiveDir,join(scratch,'copy'));
    };
  }
  if(values['memory-archive']){
    const path=resolve(values['memory-archive']);const scratch=await mkdtemp(join(output,'archive-'));
    // open() requires a new child so the original archived runtime remains untouched.
    const result=JSON.parse(await readFile(join(path,'run/report.json'),'utf8'));
    if(result.results.length!==1)throw new Error('This legacy archive adapter expects one case per archive; do not attribute shared sessions to multiple cases');
    const caseId=String(result.results[0].questionId);
    report=await readFile(join(path,'trial-summary.md'),'utf8');
    const {EvaluationArchive}=await import('@nano/node/evaluation-archive');archive=await EvaluationArchive.open(path,join(scratch,'copy'));
    const memSuite=suites.find(s=>s.id==='memory')??suites[0];
    memSuite.cases.push({id:'memory:'+caseId,title:caseId,experiment:{id:basename(path),title:basename(path)},notice:'只读原生轨迹。导入历史带 imported-history 来源；离线适配器不等于完整 IM→Node 链路。原件不修改，查看器不启动评测或模型执行。',stages:archive.sessions.map(s=>({id:s.sessionId,title:s.title,kind:'native',sessionId:s.sessionId}))});
  }
  let viewer:Awaited<ReturnType<typeof startViewer>>;
  try{viewer=await startViewer({suites,archive,haloRun,openBundleArchive,report,statePath:join(output,'state.json')})}catch(error){await archive?.close();throw error}
  console.log(viewer.url);
  const stop=()=>{
    void viewer.close()
      .then(()=>Promise.all(bundleScratches.map(dir=>rm(dir,{recursive:true,force:true}).catch(()=>{}))))
      .catch(error=>console.error(error));
  };
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)main(process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1});
