// Makes public/vendor/paddle/: the Energy Ledger's PaddleOCR reader, served by the Console itself.
//
//   npm install                       (once: @paddleocr/paddleocr-js is a dev dependency)
//   node tools/bundle-paddle.mjs      (add --v5 to also fetch the PP-OCRv5 mobile models, for comparing)
//
// It writes
//   paddle-worker.js                  tools/paddle-worker.js with PaddleOCR.js, ONNX Runtime Web
//                                     (WebAssembly build only) and OpenCV.js inside
//   ort-wasm-simd-threaded.{wasm,mjs} ONNX Runtime's WebAssembly, from the same package
//   PP-OCRv6_small_{det,rec}.tar      the models, from PaddleOCR's own model store, checked by SHA-256
//                                     (on rendered Torrent bills, scan and phone photo, v6 small read back
//                                     about 62 % of the numbers exactly, v5 mobile 50 %, Tesseract 15 %;
//                                     November 2026)
// Model files no longer named here are removed. Commit the folder afterwards. Run again only to change
// the PaddleOCR, ONNX Runtime or model version.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT = path.join(ROOT, 'public', 'vendor', 'paddle');
// Found on disk (the packages' "exports" do not list package.json): the SDK, and the ONNX Runtime it uses.
const sdkDir = path.join(ROOT, 'node_modules', '@paddleocr', 'paddleocr-js');
const ortDir = [path.join(sdkDir, 'node_modules', 'onnxruntime-web'), path.join(ROOT, 'node_modules', 'onnxruntime-web')].find(d => fs.existsSync(d));
if (!fs.existsSync(sdkDir) || !ortDir) throw new Error('Run npm install first (@paddleocr/paddleocr-js is a dev dependency).');
const ortVersion = JSON.parse(fs.readFileSync(path.join(ortDir, 'package.json'), 'utf8')).version;
const sdkVersion = JSON.parse(fs.readFileSync(path.join(sdkDir, 'package.json'), 'utf8')).version;

const STORE = 'https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0';
const MODELS = {
  'PP-OCRv6_small_det': 'd218f6fbf0f1c23d2161bd6ac7f5eaa6104fa89955c09290497e31008e2618e4',
  'PP-OCRv6_small_rec': 'd267ab077a44a0eedb1ea8f8c542d263f211de8e9d7a029bf9fcfff7e5a88fb1',
};
if (process.argv.includes('--v5')) Object.assign(MODELS, {
  'PP-OCRv5_mobile_det': '781056046c9ed77a15c94681605db6a0f62317c2e9cce6931c71da2478d4bc30',
  'PP-OCRv5_mobile_rec': 'f7e792bc836f36e7ef895ad47c426d75b0b75b1650caa6d63fe9418441ffba8c',
});

fs.mkdirSync(OUT, { recursive: true });

/*
 * OpenCV.js (an older Emscripten build) writes four of its binding helpers as source text and runs it
 * with Function(...), which the reader's security policy rightly refuses (no 'unsafe-eval'). Each is
 * replaced by the closure that does the same work, as newer Emscripten builds do without dynamic code:
 *   createNamedFunction       a wrapper with a given name that calls `body`
 *   makeDynCaller             passes its arguments on to dynCall(rawFunction, ...)
 *   craftInvokerFunction      checks the argument count, converts each argument to its wire type, calls
 *                             the C++ function, frees what needs freeing, converts the result back
 *   __emval_get_method_caller reads each argument from memory, calls handle[name](...), frees, converts
 * The build stops if one of them is no longer found, so a new OpenCV.js is looked at, not silently broken.
 */
const OPENCV_FIXES = {
  createNamedFunction: `function createNamedFunction(name,body){name=makeLegalFunctionName(name);var f=function(){"use strict";return body.apply(this,arguments)};try{Object.defineProperty(f,"name",{value:name})}catch(e){}return f}`,
  makeDynCaller: `function makeDynCaller(dynCall){var n=signature.length-1;return function(){var a=[rawFunction];for(var i=0;i<n;++i)a.push(arguments[i]);return dynCall.apply(null,a)}}`,
  craftInvokerFunction: `function craftInvokerFunction(humanName,argTypes,classType,cppInvokerFunc,cppTargetFunc){var argCount=argTypes.length;if(argCount<2){throwBindingError("argTypes array size mismatch! Must at least get return value and 'this' types!")}var isClassMethodFunc=argTypes[1]!==null&&classType!==null;var needsDestructorStack=false;for(var i=1;i<argTypes.length;++i){if(argTypes[i]!==null&&argTypes[i].destructorFunction===undefined){needsDestructorStack=true;break}}var returns=argTypes[0].name!=="void";var expected=argCount-2;var f=function(){if(arguments.length!==expected){throwBindingError("function "+humanName+" called with "+arguments.length+" arguments, expected "+expected+" args!")}var destructors=needsDestructorStack?[]:null;var wired=[];if(isClassMethodFunc){wired.push(argTypes[1].toWireType(destructors,this))}for(var i=0;i<expected;++i){wired.push(argTypes[i+2].toWireType(destructors,arguments[i]))}var rv=cppInvokerFunc.apply(null,[cppTargetFunc].concat(wired));if(needsDestructorStack){runDestructors(destructors)}else{for(var i=isClassMethodFunc?1:2;i<argTypes.length;++i){if(argTypes[i].destructorFunction!==null){argTypes[i].destructorFunction(wired[isClassMethodFunc?i-1:i-2])}}}if(returns){return argTypes[0].fromWireType(rv)}};try{Object.defineProperty(f,"name",{value:makeLegalFunctionName(humanName)})}catch(e){}return f}`,
  __emval_get_method_caller: `function __emval_get_method_caller(argCount,argTypes){var types=__emval_lookupTypes(argCount,argTypes);var retType=types[0];var invokerFunction=function(handle,name,destructors,args){var a=[];var offset=0;for(var i=0;i<argCount-1;++i){a.push(types[i+1].readValueFromPointer(args+offset));offset+=types[i+1]["argPackAdvance"]}var rv=handle[name].apply(handle,a);for(var i=0;i<argCount-1;++i){if(types[i+1]["deleteObject"]){types[i+1].deleteObject(a[i])}}if(!retType.isVoid){return retType.toWireType(destructors,rv)}};return __emval_addMethodCaller(invokerFunction)}`,
};
/** Where `function name(...) {...}` ends, counting braces outside string literals. */
function functionSpan(src, name) {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0 || src.indexOf(`function ${name}(`, start + 1) >= 0) return null; // missing, or more than one
  let depth = 0, quote = null;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    const c = src[i];
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return [start, i + 1];
  }
  return null;
}
const noEvalOpenCv = {
  name: 'opencv-without-eval',
  setup(b) {
    b.onLoad({ filter: /[\\/]@techstark[\\/]opencv-js[\\/]dist[\\/]opencv\.js$/ }, args => {
      let src = fs.readFileSync(args.path, 'utf8');
      for (const [name, to] of Object.entries(OPENCV_FIXES)) {
        const span = functionSpan(src, name);
        if (!span) throw new Error(`OpenCV.js has changed: ${name} was not found once; look at tools/bundle-paddle.mjs`);
        if (!/\bFunction[(,]/.test(src.slice(...span))) throw new Error(`OpenCV.js has changed: ${name} no longer builds code from text; look at tools/bundle-paddle.mjs`);
        src = src.slice(0, span[0]) + to + src.slice(span[1]);
      }
      if (/new_\(Function|new Function\(/.test(src)) throw new Error('OpenCV.js still builds code from text somewhere; look at tools/bundle-paddle.mjs');
      return { contents: src, loader: 'js' };
    });
  },
};

await build({
  entryPoints: [path.join(HERE, 'paddle-worker.js')],
  outfile: path.join(OUT, 'paddle-worker.js'),
  bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true, legalComments: 'eof',
  // The WebAssembly-only build of ONNX Runtime: no WebGPU, so a 12 MB runtime instead of 25 MB.
  alias: { 'onnxruntime-web': 'onnxruntime-web/wasm' },
  // OpenCV.js and ONNX Runtime check for Node.js before using these; in a browser they are never loaded.
  external: ['fs', 'path', 'crypto', 'worker_threads', 'perf_hooks', 'os', 'url', 'module'],
  plugins: [noEvalOpenCv],
  logLevel: 'warning',
});
if (/new Function\(|\beval\(/.test(fs.readFileSync(path.join(OUT, 'paddle-worker.js'), 'utf8'))) {
  throw new Error('paddle-worker.js still evaluates strings as code; the reader would be refused by its security policy');
}

for (const f of ['ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs']) fs.copyFileSync(path.join(ortDir, 'dist', f), path.join(OUT, f));

for (const [name, sha] of Object.entries(MODELS)) {
  const file = path.join(OUT, `${name}.tar`);
  const ok = () => fs.existsSync(file) && crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') === sha;
  if (!ok()) {
    const res = await fetch(`${STORE}/${name}_onnx_infer.tar`);
    if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    if (!ok()) { fs.rmSync(file); throw new Error(`${name}: the download does not match its SHA-256`); }
  }
}

// Models from an earlier build that are no longer used would only be shipped for nothing.
for (const f of fs.readdirSync(OUT)) if (f.endsWith('.tar') && !MODELS[f.slice(0, -4)]) fs.rmSync(path.join(OUT, f));

fs.writeFileSync(path.join(OUT, 'VERSION.txt'),
  `@paddleocr/paddleocr-js ${sdkVersion}, onnxruntime-web ${ortVersion} (wasm), models: ${Object.keys(MODELS).join(', ')}\n`);
for (const f of fs.readdirSync(OUT)) console.log(`${(fs.statSync(path.join(OUT, f)).size / 1048576).toFixed(1).padStart(6)} MB  ${f}`);
