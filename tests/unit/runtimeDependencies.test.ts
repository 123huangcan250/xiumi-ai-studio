import {afterAll,beforeAll,expect,it,vi} from 'vitest'
import {mkdirSync,writeFileSync,mkdtempSync,readFileSync,rmSync,existsSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {collectDependencyGraph,copyRuntimeDependencies,planHoistedLayout} from '../../scripts/runtimeDependencies'
vi.mock('node:fs', async (importOriginal) => {
 const actual = await importOriginal<typeof import('node:fs')>()
 return {...actual, realpathSync: vi.fn(actual.realpathSync)}
})
let root:string
beforeAll(()=>{root=mkdtempSync(join(tmpdir(),'xiumi-package-deps-'))})
afterAll(()=>rmSync(root,{recursive:true,force:true}))
const make=(dir:string,name:string,version:string,dependencies:Record<string,string>={})=>{mkdirSync(dir,{recursive:true});writeFileSync(join(dir,'package.json'),JSON.stringify({name,version,main:'index.js',dependencies}));writeFileSync(join(dir,'index.js'),`module.exports='${version}'`)}
it('retains incompatible nested runtime versions instead of flattening names',()=>{
 const source=join(root,'source'),output=join(root,'output','node_modules')
 make(join(source,'node_modules/a'),'a','1',{shared:'1'});make(join(source,'node_modules/a/node_modules/shared'),'shared','1')
 make(join(source,'node_modules/b'),'b','1',{shared:'2'});make(join(source,'node_modules/b/node_modules/shared'),'shared','2')
 copyRuntimeDependencies(['a','b'],source,output)
 expect(createRequire(join(output,'a/package.json'))('shared')).toBe('1')
 expect(createRequire(join(output,'b/package.json'))('shared')).toBe('2')
 // The first version (alphabetical, breadth-first) is hoisted; only the conflicting one stays nested.
 expect(JSON.parse(readFileSync(join(output,'shared/package.json'),'utf8')).version).toBe('1')
 expect(existsSync(join(output,'a/node_modules'))).toBe(false)
 expect(JSON.parse(readFileSync(join(output,'b/node_modules/shared/package.json'),'utf8')).version).toBe('2')
})
it('resolves dependency cycles through ancestor modules without recursion or symlinks',()=>{
 const source=join(root,'cycles'),output=join(root,'cycles-output','node_modules')
 make(join(source,'node_modules/a'),'a','1',{b:'1'});make(join(source,'node_modules/b'),'b','1',{a:'1'})
 copyRuntimeDependencies(['a'],source,output)
 expect(createRequire(join(output,'b/package.json'))('a')).toBe('1')
 expect(existsSync(join(output,'a/node_modules'))).toBe(false)
 expect(existsSync(join(output,'b/node_modules'))).toBe(false)
})

it('skips only absent optional packages and propagates resolution permission failures',async()=>{
 const source=join(root,'optional'),output=join(root,'optional-output','node_modules')
 const pkg=join(source,'node_modules/a')
 make(pkg,'a','1')
 writeFileSync(join(pkg,'package.json'),JSON.stringify({name:'a',version:'1',optionalDependencies:{missing:'1'}}))
 expect(()=>copyRuntimeDependencies(['a'],source,output)).not.toThrow()
 make(join(source,'node_modules/blocked'),'blocked','1')
 writeFileSync(join(pkg,'package.json'),JSON.stringify({name:'a',version:'1',optionalDependencies:{blocked:'1'}}))
 const actual=await vi.importActual<typeof import('node:fs')>('node:fs')
 const denied=Object.assign(new Error('permission denied'),{code:'EACCES'})
 vi.mocked(realpathSync).mockImplementation((path,options)=>{
  if(String(path).endsWith('blocked'))throw denied
  return actual.realpathSync(path,options as never)
 })
 try {expect(()=>copyRuntimeDependencies(['a'],source,output)).toThrow(denied)}
 finally {vi.mocked(realpathSync).mockImplementation(actual.realpathSync)}
})

const layoutOf=(names:string[],source:string)=>Object.fromEntries(planHoistedLayout(collectDependencyGraph(names,source)).map(p=>[p.path,JSON.parse(readFileSync(join(p.dir,'package.json'),'utf8')).version]))
it('hoists a shared dependency to the top level once',()=>{
 const source=join(root,'hoist'),output=join(root,'hoist-output','node_modules')
 make(join(source,'node_modules/a'),'a','1',{c:'1'});make(join(source,'node_modules/b'),'b','1',{c:'1'})
 make(join(source,'node_modules/c'),'c','1',{d:'1'});make(join(source,'node_modules/d'),'d','1')
 expect(layoutOf(['a','b'],source)).toEqual({a:'1',b:'1',c:'1',d:'1'})
 copyRuntimeDependencies(['a','b'],source,output)
 expect(createRequire(join(output,'c/package.json'))('d')).toBe('1')
})

it('nests a conflicting version under the package that needs it and keeps its own deps resolvable',()=>{
 const source=join(root,'conflict'),output=join(root,'conflict-output','node_modules')
 // a -> x@1 ; b -> x@2 -> y@2 ; root also hoists y@1 via a
 make(join(source,'node_modules/a'),'a','1',{x:'1',y:'1'})
 make(join(source,'node_modules/x'),'x','1');make(join(source,'node_modules/y'),'y','1')
 make(join(source,'node_modules/b'),'b','1',{x:'2'})
 make(join(source,'node_modules/b/node_modules/x'),'x','2',{y:'2'})
 make(join(source,'node_modules/b/node_modules/x/node_modules/y'),'y','2')
 expect(layoutOf(['a','b'],source)).toEqual({a:'1',b:'1',x:'1',y:'1','b/node_modules/x':'2','b/node_modules/y':'2'})
 copyRuntimeDependencies(['a','b'],source,output)
 expect(createRequire(join(output,'a/package.json'))('x')).toBe('1')
 expect(createRequire(join(output,'b/package.json'))('x')).toBe('2')
 expect(createRequire(join(output,'b/node_modules/x/package.json'))('y')).toBe('2')
 expect(createRequire(join(output,'a/package.json'))('y')).toBe('1')
})

it('never hoists a version into a folder where it would shadow a lookup already passing through',()=>{
 const source=join(root,'shadow'),output=join(root,'shadow-output','node_modules')
 // a puts m@1 q@1 r@1 at the top; p needs m@2 and r@2, so both nest under p.
 // p/node_modules/m (m@2) finds q@1 by looking through p/node_modules up to the top.
 // r@2 needs q@2: hoisting it into p/node_modules would hijack m@2's lookup, so it must stay under r.
 make(join(source,'node_modules/a'),'a','1',{m:'1',q:'1',r:'1'})
 make(join(source,'node_modules/m'),'m','1');make(join(source,'node_modules/q'),'q','1');make(join(source,'node_modules/r'),'r','1')
 make(join(source,'node_modules/p'),'p','1',{m:'2',r:'2'})
 make(join(source,'node_modules/p/node_modules/m'),'m','2',{q:'1'})
 make(join(source,'node_modules/p/node_modules/r'),'r','2',{q:'2'})
 make(join(source,'node_modules/p/node_modules/r/node_modules/q'),'q','2')
 expect(layoutOf(['a','p'],source)).toEqual({a:'1',p:'1',m:'1',q:'1',r:'1','p/node_modules/m':'2','p/node_modules/r':'2','p/node_modules/r/node_modules/q':'2'})
 copyRuntimeDependencies(['a','p'],source,output)
 expect(createRequire(join(output,'p/node_modules/m/package.json'))('q')).toBe('1')
 expect(createRequire(join(output,'p/node_modules/r/package.json'))('q')).toBe('2')
})

it('gives the same layout whatever order the roots are listed in',()=>{
 const source=join(root,'conflict')
 expect(layoutOf(['b','a'],source)).toEqual(layoutOf(['a','b'],source))
})

it('leaves out packages the include filter rejects',()=>{
 const source=join(root,'filter'),output=join(root,'filter-output','node_modules')
 make(join(source,'node_modules/s'),'s','1')
 writeFileSync(join(source,'node_modules/s/package.json'),JSON.stringify({name:'s',version:'1',optionalDependencies:{'@img/keep':'1','@img/drop':'1'}}))
 make(join(source,'node_modules/@img/keep'),'@img/keep','1');make(join(source,'node_modules/@img/drop'),'@img/drop','1')
 const copied=copyRuntimeDependencies(['s'],source,output,{include:n=>n!=='@img/drop'})
 expect([...copied].sort()).toEqual(['@img/keep','s'])
 expect(existsSync(join(output,'@img/keep/package.json'))).toBe(true)
 expect(existsSync(join(output,'@img/drop'))).toBe(false)
})
