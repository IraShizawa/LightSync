// Generate deterministic cross-platform reference samples from the same JS
// renderer used by the real browser, never from a copy of the Swift code.
import { lightAt } from "../Server/public/live-engine.js";
const cases = [];
for (const effect of ["solid","fade-in","fade-out","gradient","pulse","wave","blackout"]) {
  for (const durationMs of [1600, 3200, 3600000]) {
    for (const group of ["A","B","C"]) {
      for (const reducedMotion of [false,true]) {
        for (const level of [0,0.45,1]) {
          for (const elapsed of [-1,0,1,150,180,359,360,499,500, durationMs/2, durationMs-501, durationMs-1, durationMs]) {
            const cue = {effect,durationMs,level,color:"#ffffff",secondary:"#0a53e9"};
            cases.push({...cue, group,reducedMotion,elapsed,expected:lightAt(cue,elapsed,group,reducedMotion)});
          }
        }
      }
    }
  }
}
console.log(JSON.stringify(cases));
