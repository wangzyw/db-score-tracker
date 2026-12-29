/* Rectified lamp OCR: phrase-level foreground stroke templates from fixed game UI.
 * Unknown labels return null; callers may run their existing OCR for other lamps. */
(function(global){
"use strict";
const T={"A":{"w":114,"h":19,"px":[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,255,255,255,255,181,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,51,185,255,255,255,255,255,255,173,143,17,0,0,255,255,255,167,0,0,0,0,0,0,0,0,0,0,0,0,0,0,116,246,255,255,255,255,255,255,255,255,0,0,0,0,0,0,0,0,60,255,255,255,255,0,0,0,0,0,0,0,0,0,204,255,255,255,255,255,255,255,255,255,255,255,139,0,0,0,0,0,0,0,0,0,0,0,0,255,255,255,255,255,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,255,255,255,255,255,255,255,255,255,204,163,22,0,0,246,255,255,255,0,0,0,0,0,0,0,0,0,0,0,0,121,255,255,255,255,255,255,255,255,255,255,255,0,0,0,0,0,0,0,0,255,255,255,255,255,0,0,0,0,0,0,0,0,0,255,255,255,255,255,255,255,255,255,255,255,255,255,227,0,0,0,0,0,0,0,0,0,0,241,255,255,255,255,255,32,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,255,255,255,255,255,227,209,255,255,255,216,173,0,0,0,255,255,255,255,0,0,0,0,0,0,0,0,0,0,0,255,255,255,255,255,255,255,255,255,255,255,255,194,0,0,0,0,0,0,0,5,255,167,255,236,255,255,0,0,0,0,0,0,0,0,255,255,255,255,255,255,255,255,255,255,255,255,255,255,190,0,0,0,0,0,0,0,0,0,255,255,255,255,255,255,246,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,255,255,246,255,93,0,0,0,0,0,0,0,0,0,0,0,139,255,255,255,0,0,0,0,0,0,0,0,0,0,0,255,241,255,255,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,176,255,255,255,255,255,255,0,0,0,0,0,0,0,0,255,255,255,14,0,0,0,0,0,0,0,93,255,255,255,0,0,0,0,0,0,0,0,195,255,255,15,0,246,255,204,93,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,241,255,255,0,0,0,0,0,0,0,0,0,0,0,0,0,97,232,255,255,0,0,0,0,0,0,0,0,0,0,111,255,255,255,5,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,255,181,255,0,134,255,116,255,0,0,0,0,0,0,0,255,255,255,79,0,0,0,0,0,0,0,0,181,250,232,0,0,0,0,0,0,0,0,255,255,255,0,0,236,181,255,153,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,209,255,255,255,0,0,0,0,0,0,0,0,0,0,0,0,0,144,218,255,199,0,0,0,0,0,0,0,0,0,0,172,255,255,162,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,79,255,241,162,0,0,255,255,185,0,0,0,0,0,0,0,218,255,255,107,0,0,0,0,0,0,0,0,172,255,176,32,0,0,0,0,0,0,116,111,255,139,0,0,0,176,255,223,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,144,255,176,185,0,0,0,0,0,0,0,0,0,0,0,0,0,125,199,241,167,0,0,0,0,0,0,0,0,0,0,185,209,148,148,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,185,223,167,0,0,0,144,236,176,74,0,0,0,0,0,0,232,250,190,19,0,0,0,0,0,0,0,18,255,255,236,0,0,0,0,0,0,0,158,153,255,0,0,0,0,111,158,199,79,0,0,0,0,0,0,0,0,0,0,0,0,0,0,111,236,158,139,0,0,0,0,0,0,0,0,0,0,0,0,0,70,144,172,125,0,0,0,0,0,0,0,0,0,0,153,144,195,209,111,148,148,148,139,139,139,139,130,130,0,0,0,0,0,0,213,232,111,0,0,0,0,172,223,139,0,0,0,0,0,0,158,250,232,190,121,158,209,97,185,32,148,130,111,97,56,0,0,0,0,0,0,0,0,190,46,0,0,0,0,0,14,83,116,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,14,0,0,0,0,0,0,0,0,0,0,0,0,0,0,5,97,102,70,0,0,0,0,0,0,0,0,0,0,0,0,97,71,51,74,74,65,65,65,65,65,56,134,0,0,0,0,0,0,65,23,0,0,0,0,0,0,14,70,0,0,0,0,0,0,37,9,9,37,56,97,97,0,65,70,42,232,0,37,0,0,0,0,0,0,0,74,23,60,0,0,0,0,0,0,23,60,74,0,0,0,0,0,0,0,0,0,0,0,0,0,0,148,42,116,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,107,93,28,0,0,0,0,0,0,0,0,0,0,116,55,116,60,28,0,0,0,0,0,0,0,0,0,0,0,0,0,0,70,0,51,0,0,0,0,0,56,70,14,74,0,0,0,0,0,14,144,121,125,23,42,19,0,93,218,0,23,0,0,0,0,0,0,0,0,0,121,158,167,176,139,195,116,172,116,195,185,111,70,0,0,0,0,0,0,0,0,0,0,0,0,0,130,74,121,9,0,0,0,0,0,0,0,0,0,0,0,0,0,0,176,158,70,0,0,0,0,0,0,0,0,0,0,97,139,102,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,167,42,102,153,79,236,93,93,93,158,74,153,0,0,0,0,0,97,56,9,0,0,0,0,0,0,70,46,51,42,0,0,0,0,0,0,0,181,176,176,255,255,125,255,204,255,190,190,232,204,204,46,0,0,0,0,0,0,0,0,0,0,0,0,116,255,218,241,0,0,0,0,0,0,0,0,0,0,0,0,0,0,255,241,218,0,0,0,0,0,0,0,0,0,0,139,255,255,134,0,0,0,0,0,0,0,0,0,0,0,0,0,0,158,209,199,218,223,232,255,190,255,185,250,223,176,167,0,0,0,0,185,255,255,102,0,0,0,0,0,65,255,139,148,0,0,0,0,0,0,0,246,255,241,74,0,116,0,5,70,23,0,144,255,255,255,0,0,0,0,0,0,0,0,0,0,0,0,0,255,144,255,83,0,0,0,0,0,0,0,0,0,0,0,0,5,255,255,255,0,0,0,0,0,0,0,0,0,0,97,255,255,255,70,0,0,0,0,0,0,0,0,0,0,0,0,88,227,144,250,46,0,70,0,14,56,14,14,255,162,255,0,0,0,0,209,209,246,88,0,0,0,0,0,0,213,241,213,88,0,0,0,0,0,255,255,255,255,0,0,0,0,0,0,0,0,0,255,255,232,74,0,0,0,0,0,0,0,0,0,0,0,0,162,255,232,255,185,56,0,0,37,51,42,0,139,0,0,0,0,223,255,255,218,32,0,0,0,0,0,0,0,0,0,255,223,255,255,121,97,60,28,9,5,14,23,130,0,0,0,195,255,255,0,0,0,0,0,0,0,0,0,241,232,236,255,0,0,0,102,255,223,167,0,0,0,0,0,0,167,172,199,255,0,0,0,0,0,255,255,255,37,0,0,0,0,0,0,0,0,0,158,255,255,255,0,0,0,0,0,0,0,0,0,0,0,0,0,79,255,255,255,255,255,255,255,255,232,255,255,0,0,0,0,0,255,255,255,255,255,255,255,255,255,255,46,0,0,0,125,255,255,255,255,255,255,255,255,255,255,218,0,0,204,255,255,255,0,0,0,0,0,0,0,0,0,5,255,255,255,83,0,0,255,255,250,153,0,0,0,0,0,0,0,255,255,255,190,0,0,0,116,255,255,255,0,0,0,0,0,0,0,0,0,0,70,255,255,255,0,0,0,0,0,0,0,0,0,0,0,0,0,0,74,255,255,255,255,255,255,255,255,255,167,74,0,0,0,0,0,236,255,255,255,255,255,255,255,255,107,0,0,0,0,181,255,255,255,255,255,255,255,255,255,255,0,0,195,255,255,28,0,0,0,0,0,0,0,0,0,0,241,255,255,255,0,0,255,255,255,218,0,0,0,0,0,0,0,0,255,255,255,218,0,0,0,14,42,0,0,0,0,0,0,0,0,0,0,0,0,0,32,9,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,37,60,37,19,14,102,0,0,0,0,0,0,0,0,0,0,51,74,74,42,9,56,0,0,0,0,0,0,0,23,28,32,42,51,56,65,65,102,0,0,5,9,139,0,0,0,0,0,0,0,0,0,0,0,0,74,46,60,0,0,0,51,0,0,0,0,0,0,0,0,0,0,0,83,60,56,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]},"F":{"w":94,"h":19,"px":[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,46,241,255,255,255,255,250,195,147,92,0,0,0,0,0,0,0,61,145,101,144,89,0,0,0,0,0,0,0,0,0,67,92,176,89,0,0,0,0,127,167,37,0,0,0,0,0,0,0,0,0,0,0,0,0,0,51,215,231,252,255,255,255,255,255,125,0,0,0,0,146,255,255,255,255,166,107,123,200,255,255,87,36,0,0,0,0,0,0,0,0,0,93,133,213,255,255,255,255,255,255,223,155,103,0,0,0,0,0,0,0,188,241,241,223,172,33,0,0,0,0,0,0,0,0,199,236,230,144,0,0,0,31,204,198,139,0,0,0,0,0,0,0,0,0,0,0,0,53,199,255,255,255,255,255,255,255,255,255,190,0,0,0,0,248,255,255,255,255,255,213,227,255,255,255,255,241,56,0,0,0,0,0,0,0,150,246,255,255,255,255,255,255,255,246,182,118,33,0,0,0,0,0,0,6,255,255,255,220,186,184,0,0,0,0,0,0,0,0,255,255,255,246,0,0,0,76,255,255,199,0,0,0,0,0,0,0,0,0,0,0,87,227,255,255,255,255,227,201,203,223,233,234,74,0,0,0,0,206,255,255,255,255,235,164,170,235,255,255,255,255,209,61,0,0,0,0,0,150,255,255,255,204,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,70,255,255,255,255,255,232,41,0,0,0,0,0,0,0,255,255,255,255,0,0,0,105,255,239,238,0,0,0,0,0,0,0,0,0,0,4,191,255,255,255,0,0,0,0,0,0,0,0,0,0,0,0,0,162,255,255,115,0,0,0,0,0,0,0,191,255,250,195,0,0,0,0,0,188,255,255,201,16,0,0,0,0,0,0,0,0,0,0,0,0,0,0,3,198,255,255,24,255,255,166,166,0,0,0,0,0,0,0,255,255,255,255,0,0,0,124,255,255,242,0,0,0,0,0,0,0,0,0,0,156,255,255,220,150,0,0,0,0,0,0,0,0,0,0,0,0,0,151,226,242,150,0,0,0,0,0,0,0,46,209,234,236,116,0,0,0,40,247,255,255,153,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,150,255,255,255,0,123,250,255,255,42,0,0,0,0,0,0,255,255,255,255,0,0,0,172,255,255,242,0,0,0,0,0,0,0,0,0,0,255,255,255,255,0,0,0,0,0,0,0,0,0,0,0,0,0,0,148,223,239,150,0,0,0,0,0,0,0,0,196,255,225,199,20,0,0,72,255,255,255,199,94,16,5,0,0,0,0,0,0,0,0,0,0,0,0,231,255,255,94,0,0,177,239,255,172,0,0,0,0,0,0,255,255,255,250,0,0,0,169,255,255,239,0,0,0,0,0,0,0,0,0,3,255,255,255,255,89,56,21,0,0,0,0,0,0,0,0,0,0,0,210,247,255,153,0,0,0,0,0,0,0,0,193,255,252,242,49,0,0,81,239,255,255,255,244,255,255,255,255,252,236,212,187,84,0,0,0,0,102,255,242,255,3,0,0,86,255,255,255,0,0,0,0,0,0,255,255,255,236,0,0,0,166,255,255,234,0,0,0,0,0,0,0,0,0,46,255,255,255,255,255,255,255,242,231,247,255,255,255,180,0,0,0,0,215,225,255,191,0,0,0,0,0,0,0,0,142,247,225,247,70,0,0,59,191,236,255,255,255,255,255,255,255,255,247,215,196,132,0,0,0,0,201,252,239,148,0,0,0,0,220,158,255,142,0,0,0,0,0,231,255,255,234,0,0,0,164,255,255,217,0,0,0,0,0,0,0,0,0,99,250,255,255,255,255,255,255,231,223,239,255,255,255,234,11,0,0,0,215,223,255,239,0,0,0,0,0,0,0,0,121,209,201,239,64,0,0,48,188,236,255,239,191,220,209,201,193,185,161,132,94,23,0,0,0,81,250,236,255,225,142,56,102,137,255,255,255,255,40,0,0,0,0,239,255,255,228,0,0,0,161,255,255,209,0,0,0,0,0,0,0,0,0,71,223,255,255,255,250,228,199,166,156,174,196,209,209,59,0,0,0,0,228,255,255,250,0,0,0,0,0,0,0,0,148,236,242,255,64,0,0,70,228,255,255,129,13,0,0,0,0,0,0,0,0,0,0,0,0,231,255,255,255,255,255,220,207,255,255,255,255,255,137,0,0,0,0,255,255,255,234,0,0,0,156,255,255,220,0,0,0,0,0,0,0,0,0,0,207,255,255,255,40,0,0,0,0,0,0,0,0,0,0,0,0,0,220,255,255,217,0,0,0,0,0,0,0,0,145,255,255,252,48,0,0,73,244,255,255,75,0,0,0,0,0,0,0,0,0,0,0,0,43,255,255,255,255,255,255,255,244,255,255,255,255,255,236,0,0,0,0,255,255,255,231,0,0,0,150,255,255,255,0,0,0,0,0,0,0,0,0,0,217,255,255,255,13,0,0,0,0,0,0,0,0,0,0,0,0,0,207,247,255,193,0,0,0,0,0,0,0,0,185,255,247,199,0,0,0,65,225,255,244,67,0,0,0,0,0,0,0,0,0,0,0,0,165,255,255,255,217,150,129,35,109,86,212,242,255,255,255,2,0,0,0,255,255,255,225,0,0,0,145,250,255,255,0,0,0,0,0,0,0,0,0,0,242,255,244,255,132,0,0,0,0,0,0,0,0,0,0,0,0,0,184,255,255,201,0,0,0,0,0,0,0,51,255,255,239,140,0,0,0,82,158,210,228,0,0,0,0,0,0,0,0,0,0,0,0,24,122,187,216,10,0,0,0,0,0,0,0,0,223,244,246,174,0,0,0,241,228,199,187,0,0,0,0,145,255,255,236,161,99,67,51,27,8,29,0,0,0,207,255,255,255,185,153,121,115,129,137,129,107,31,0,0,0,0,250,252,255,191,174,153,137,134,148,169,183,234,250,250,124,0,0,0,0,67,156,218,255,0,0,0,0,0,0,0,0,0,0,0,0,52,147,181,139,0,0,0,0,0,0,0,0,0,79,213,223,152,65,0,0,173,212,132,114,0,0,0,0,84,228,234,244,255,255,255,255,255,255,126,26,0,0,66,196,255,255,255,255,255,255,255,255,255,255,118,0,0,0,0,228,255,255,255,255,255,255,255,255,255,255,255,255,158,21,0,0,0,0,35,106,163,184,0,0,0,0,0,0,0,0,0,0,0,0,57,101,107,43,0,0,0,0,0,0,0,0,0,0,158,156,133,121,0,0,105,175,92,79,0,0,0,0,0,0,219,255,255,255,255,244,223,225,94,22,0,0,0,22,102,193,255,255,255,255,255,255,255,250,90,0,0,0,0,156,228,255,255,255,255,255,255,255,255,255,153,99,7,0,0,0,0,0,0,8,21,31,0,0,0,0,0,0,0,0,0,0,0,0,6,7,6,0,0,0,0,0,0,0,0,0,0,0,10,0,17,7,0,0,9,15,0,1,0,0,0,0,0,0,0,0,2,38,49,54,61,69,0,0,0,0,0,0,0,0,56,71,84,88,78,68,60,61,0,0,0,0,0,22,31,51,47,52,56,67,63,58,59,54,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]}};
const clip=(v,l,h)=>Math.min(h,Math.max(l,v));
function signal(im,k){
 const w=im.width,h=im.height,px=im.data,n=w*h;const s=new Float32Array(n);
 if(k==='F'){
  for(let p=0;p<n;p++){let i=p*4,r=px[i],g=px[i+1],b=px[i+2];
   s[p]=clip(Math.min(r-g-16,r-b-5)/55,0,1)*clip((r-103)/95,0,1)}
  return s;
 }
 const lum=new Float32Array(n),lo=new Float32Array(n),eroded=new Float32Array(n),up=new Float32Array(n),opened=new Float32Array(n);
 for(let p=0;p<n;p++)lum[p]=Math.min(px[p*4],px[p*4+2]);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){let z=255;for(let i=-2;i<=2;i++)z=Math.min(z,lum[y*w+clip(x+i,0,w-1)]);lo[y*w+x]=z}
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){let z=255;for(let i=-2;i<=2;i++)z=Math.min(z,lo[clip(y+i,0,h-1)*w+x]);eroded[y*w+x]=z}
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){let z=0;for(let i=-2;i<=2;i++)z=Math.max(z,eroded[y*w+clip(x+i,0,w-1)]);up[y*w+x]=z}
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){let z=0;for(let i=-2;i<=2;i++)z=Math.max(z,up[clip(y+i,0,h-1)*w+x]);opened[y*w+x]=z}
 for(let p=0;p<n;p++){const i=p*4,g=px[i+1],b=px[i+2],l=lum[p];
  s[p]=clip((l-opened[p]-7)/55,0,1)*clip((b-g-4)/25,0,1)*clip((l-106)/55,0,1)}
 return s;
}
function linecut(im,k){
 const w=im.width,h=im.height,n=w*h,s=signal(im,k);const binary=new Uint8Array(n);
 for(let i=0;i<n;i++)binary[i]=s[i]>.16?1:0;
 const row=new Float32Array(h),sm=new Float32Array(h);let peak=0,pivot=0;
 for(let y=0;y<h;y++)for(let x=Math.round(w*.11);x<Math.round(w*.84);x++)row[y]+=binary[y*w+x];
 for(let y=0;y<h;y++){sm[y]=(row[y-1]||0)*.25+row[y]*.5+(row[y+1]||0)*.25;if(sm[y]>peak){peak=sm[y];pivot=y}}
 if(peak<Math.max(3,w*.035))return null;
 let a=pivot,z=pivot;while(a>0&&sm[a-1]>=peak*.26)a--;while(z<h-1&&sm[z+1]>=peak*.26)z++;
 const dh=z-a+1;if(dh<h*.17||dh>h*.75)return null;
 const ya=Math.max(0,a-Math.round(dh*.25)),yb=Math.min(h,z+1+Math.round(dh*.25));
 const seen=new Uint8Array(n),keep=new Uint8Array(n);
 let lx=w,rx=0,ty=h,by=0;
 for(let i=0;i<n;i++){
  if(!binary[i]||seen[i])continue;const q=[i];seen[i]=1;let x0=w,x1=0,y0=h,y1=0;
  for(let j=0;j<q.length;j++){
   const p=q[j],x=p%w,y=Math.floor(p/w);
   x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
   for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
    const X=x+dx,Y=y+dy;if(X<0||X>=w||Y<0||Y>=h)continue;
    const v=Y*w+X;if(binary[v]&&!seen[v]){seen[v]=1;q.push(v)}
   }
  }
  const hh=y1-y0+1,ww=x1-x0+1,hit=Math.max(0,Math.min(y1+1,yb)-Math.max(y0,ya));
  if(q.length>=2&&hh>=2&&hit>=hh*.69&&y0!==0&&y1+1!==h&&ww<.88*w){
   for(const p of q)keep[p]=1;
   lx=Math.min(lx,x0);rx=Math.max(rx,x1);ty=Math.min(ty,y0);by=Math.max(by,y1);
  }
 }
 if(lx===w||rx-lx<w*.15)return null;
 const x0=Math.max(0,lx-1),x1=Math.min(w,rx+2),y0=Math.max(0,ty-1),y1=Math.min(h,by+2);
 const r=new Float32Array((x1-x0)*(y1-y0));
 for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
  let on=false;
  for(let dy=-1;dy<=1&&!on;dy++)for(let dx=-1;dx<=1;dx++){const X=x+dx,Y=y+dy;if(X>=0&&X<w&&Y>=0&&Y<h&&keep[Y*w+X]){on=true;break}}
  if(on)r[(y-y0)*(x1-x0)+x-x0]=s[y*w+x];
 }
 return {w:x1-x0,h:y1-y0,px:r};
}
function at(a,x,y){
 if(x<-1||y<-1||x>a.w||y>a.h)return 0;
 const x0=Math.floor(x),y0=Math.floor(y),fx=x-x0,fy=y-y0;
 const read=(X,Y)=>X>=0&&Y>=0&&X<a.w&&Y<a.h?a.px[Y*a.w+X]:0;
 return read(x0,y0)*(1-fx)*(1-fy)+read(x0+1,y0)*fx*(1-fy)+read(x0,y0+1)*(1-fx)*fy+read(x0+1,y0+1)*fx*fy;
}
function resize(a,w,h){
 w=Math.max(1,Math.round(w));h=Math.max(1,Math.round(h));
 const px=new Float32Array(w*h);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++)px[y*w+x]=at(a,clip((x+.5)*a.w/w-.5,0,a.w-1),clip((y+.5)*a.h/h-.5,0,a.h-1));
 return {w,h,px};
}
function norm(a){return resize(a,Math.round(a.w*34/a.h),34)}
function rotate(a,ang){
 const A=Math.cos(ang*Math.PI/180),B=Math.sin(ang*Math.PI/180);
 const w=a.w+14,h=a.h+14,px=new Float32Array(w*h);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){
  const dx=x-w/2,dy=y-h/2;
  px[y*w+x]=at(a,A*dx-B*dy+a.w/2,B*dx+A*dy+a.h/2)
 }
 return {w,h,px};
}
function variants(v){
 const src=norm({w:v.w,h:v.h,px:Float32Array.from(v.px,x=>x/255)});
 let left=src.w,right=0,top=src.h,bottom=0;
 for(let y=0;y<src.h;y++)for(let x=0;x<src.w;x++)if(src.px[y*src.w+x]>.02){left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y)}
 const w=right-left+1,h=bottom-top+1,px=new Float32Array(w*h);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++)px[y*w+x]=src.px[(y+top)*src.w+x+left];
 const out=[];
 for(const sx of [.82,.9,1,1.1,1.2])for(const sy of [.88,1,1.1])for(const angle of [-6,-3,0,3,6]){
   const q=rotate(resize({w,h,px},w*sx,h*sy),angle);
   let norm=0;const sparse=[];
   for(let y=0;y<q.h;y++)for(let x=0;x<q.w;x++){const v=q.px[y*q.w+x];norm+=v*v;if(v>.015)sparse.push([x,y,v])}
   out.push({...q,norm,sparse});
 }
 return out;
}
const bankA=variants(T.A),bankF=variants(T.F);
function best(a,bank){
 if(!a)return 0;const n=norm(a);if(n.w>=330)return 0;
 let sa=0;for(const v of n.px)sa+=v*v;
 let best=0;
 for(const q of bank){
  const xmid=Math.floor((n.w-q.w)/2),ymid=Math.floor((n.h-q.h)/2), turn=Math.max(6,Math.round(n.w*.10));
  function grade(x,y){
   let val=0;
   for(const [xx,yy,v] of q.sparse){const X=x+xx,Y=y+yy;if(X>=0&&X<n.w&&Y>=0&&Y<n.h)val+=v*n.px[Y*n.w+X]}
   return 2*val/(sa+q.norm+1e-7);
  }
  let peak=-1, bx=0,by=0;
  for(let dy=-8;dy<=8;dy+=2)for(let dx=-turn;dx<=turn;dx+=3){
   const v=grade(xmid+dx,ymid+dy);if(v>peak){peak=v;bx=xmid+dx;by=ymid+dy}
  }
  for(let yy=by-1;yy<=by+1;yy++)for(let xx=bx-2;xx<=bx+2;xx++){best=Math.max(best,grade(xx,yy))}
 }
 return best;
}
function compare(canvas){
 const w=canvas?.width,h=canvas?.height;if(!(w>=10&&h>=6))return {A:0,F:0,marker:null};
 const im=canvas.getContext("2d").getImageData(0,0,w,h);
 const A=best(linecut(im,'A'),bankA),F=best(linecut(im,'F'),bankF);
 const marker=Math.max(A,F)>=.55&&Math.abs(A-F)>=.2?(A>F?'A-CLEAR':'FAILED'):null;
 return {A,F,marker};
}
global.IIDXMachineLamp={read:canvas=>compare(canvas).marker,compare};
})(window);

/* Result lamp recognition: gauge curve endpoint, clear marker and final lamp. */
(function(global){
  "use strict";
  function detectClearTypeFailed(canvas, clrRect) {
    const x1 = Math.max(0, Math.floor(clrRect.x1 * canvas.width));
    const y1 = Math.max(0, Math.floor(clrRect.y1 * canvas.height));
    const x2 = Math.min(canvas.width, Math.ceil(clrRect.x2 * canvas.width));
    const y2 = Math.min(canvas.height, Math.ceil(clrRect.y2 * canvas.height));
    const sw = Math.max(1, x2 - x1), sh = Math.max(1, y2 - y1);
    const px = canvas.getContext("2d", { willReadFrequently: true }).getImageData(x1, y1, sw, sh).data;
    let redOnly = 0;
    const total = sw * sh;
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i], g = px[i + 1], b = px[i + 2];
      if ((r > 110 && r - b > 45 && b < 90) || (r > 165 && r - g > 55 && r - b > 55)) redOnly++;
    }
    return redOnly / total > 0.024;
  }

  function readGaugeCurve({boxData,bw,bh,kTilt,medianOf}){
  // Step 2a: Distinguish Gauge Type strictly by Lower-Half background color (y = 55%..88%, x = 42%..85%)
  const lowR = [], lowG = [];
  for (let y = Math.floor(bh * 0.55); y < Math.floor(bh * 0.88); y += 2) {
    for (let x = Math.floor(bw * 0.42); x < Math.floor(bw * 0.85); x += 2) {
      const i = (y * bw + x) * 4;
      lowR.push(boxData[i]);
      lowG.push(boxData[i + 1]);
    }
  }
  const lowRMean = medianOf(lowR);
  const lowGMean = medianOf(lowG);
  const isHard = lowRMean > lowGMean + 25 && lowRMean > 32;

  // Step 2b: Self-calibrating Red Zone bounds [yRedTop .. borderY] using row medians
  const xLo = Math.floor(bw * 0.30), xHi = Math.floor(bw * 0.75);
  const midR = new Float32Array(bh);
  const midG = new Float32Array(bh);
  for (let y = 0; y < bh; y++) {
    const rRow = [], gRow = [];
    for (let x = xLo; x < xHi; x += 2) {
      const i = (y * bw + x) * 4;
      rRow.push(boxData[i]);
      gRow.push(boxData[i + 1]);
    }
    midR[y] = medianOf(rRow);
    midG[y] = medianOf(gRow);
  }

  let yRedTop = Math.floor(bh * 0.04);
  for (let y = 0; y < bh; y++) {
    if (midR[y] - midG[y] >= 18) {
      yRedTop = y;
      break;
    }
  }

  let borderY = Math.floor(bh * 0.44);
  if (!isHard) {
    for (let y = yRedTop + 9; y < bh; y++) {
      if (midG[y] > midR[y] + 5) {
        borderY = y;
        break;
      }
    }
  }
  const redZoneH = Math.max(10, borderY - yRedTop);
  const borderRatio = Number((redZoneH / Math.max(1, bh - yRedTop)).toFixed(3));

  // Step 2c: Dual-zone Continuous Curve Tracking (using median background reference)
  const midRedBg = (() => {
    const vals = [];
    const yEnd = Math.max(yRedTop + 5, borderY - 5);
    for (let y = yRedTop + 4; y < yEnd; y++) {
      for (let x = xLo; x < xHi; x += 2) {
        vals.push(boxData[(y * bw + x) * 4]);
      }
    }
    return vals.length ? medianOf(vals) : 80;
  })();

  const midGrnBg = (() => {
    const vals = [];
    for (let y = borderY + 6; y < bh - 6; y++) {
      for (let x = xLo; x < xHi; x += 2) {
        vals.push(boxData[(y * bw + x) * 4 + 1]);
      }
    }
    return vals.length ? medianOf(vals) : 32;
  })();

  let gaugePct = 65;
  let exactGaugePct = 65.0;
  if (!isHard) {
    const yScanLo = yRedTop + 2;
    const yScanHi = bh - 6;
    const lineBand = Math.max(2, Math.floor(bh * 0.012));

    function lineY(x) {
      let bestY = null, bestV = 60.0;
      for (let y = yScanLo; y < yScanHi; y++) {
        const nearBorder = Math.abs(y - borderY) <= lineBand;
        const i = (y * bw + x) * 4;
        const pr = boxData[i], pg = boxData[i + 1], pb = boxData[i + 2];
        const gV = pg - Math.max(pr, pb) + (pg - midGrnBg);
        const rV = pr - Math.max(pg, pb) + (pr - midRedBg);
        // Only skip the faint border divider for green/weak pixels; a bright red curve
        // sitting right at 80% (on/just above borderY) must still be tracked!
        if (!nearBorder && pg >= 90 && pg - midGrnBg >= 28 && pg >= pr && pg >= pb - 5 && gV >= bestV) {
          bestY = y;
          bestV = gV;
        }
        const rThr = Math.abs(kTilt) >= 0.045 ? 135 : 140;
        const rDiff = Math.abs(kTilt) >= 0.045 ? 30 : 35;
        if (pr >= rThr && pr - midRedBg >= rDiff && (!nearBorder || pr - Math.max(pg, pb) >= 45) && rV >= bestV) {
          bestY = y;
          bestV = rV;
        }
      }
      return bestY;
    }

    const linePts = {};
    const xs = [];
    for (let x = bw - 2; x > Math.floor(bw * 0.5); x--) {
      const ly = lineY(x);
      if (ly !== null) {
        linePts[x] = ly;
        xs.push(x);
      }
    }

    let endY = null;
    let endX = bw - 4;
    const stepTol = Math.max(10, bh * 0.14);
    for (const x of xs) {
      // Check stepwise continuity leftward (allows steep last-second climbs/drops to 100% or 0%
      // without skipping back to an earlier flat valley, while still rejecting isolated 1px border noise!)
      const chain = [linePts[x]];
      let prevY = linePts[x];
      for (let xx = x - 1; xx >= Math.max(0, x - 6) && chain.length < 4; xx--) {
        if (linePts[xx] !== undefined && Math.abs(linePts[xx] - prevY) <= stepTol) {
          chain.push(linePts[xx]);
          prevY = linePts[xx];
        }
      }
      if (chain.length >= 3) {
        // Use the rightmost 2-3 pixels so a steep final climb isn't pulled down by earlier points
        const tip = chain.slice(0, Math.min(3, chain.length)).sort((a, b) => a - b);
        endY = tip[Math.floor(tip.length / 2)];
        endX = x;
        break;
      }
    }

    if (endY !== null) {
      // Measure top red-zone edge and red/green divider AT THE EXACT SAME right-edge column (endX)
      // so camera tilt cancels out completely (0px tilt error on 78% vs 80% ASSIST EASY borderlines!).
      const rx1 = Math.max(0, endX - Math.max(12, Math.floor(bw * 0.08)));
      const rx2 = Math.min(bw, endX + 4);
      let yRedTopLocal = yRedTop;
      let borderYLocal = borderY;
      if (rx2 - rx1 >= 4) {
        const rRight = new Float32Array(bh);
        const gRight = new Float32Array(bh);
        for (let y = 0; y < bh; y++) {
          const rArr = [], gArr = [];
          for (let x = rx1; x < rx2; x++) {
            const idx = (y * bw + x) * 4;
            rArr.push(boxData[idx]);
            gArr.push(boxData[idx + 1]);
          }
          rRight[y] = medianOf(rArr);
          gRight[y] = medianOf(gArr);
        }
        for (let y = 0; y < Math.floor(bh * 0.35); y++) {
          if (rRight[y] - gRight[y] >= 18) { yRedTopLocal = y; break; }
        }
        for (let y = yRedTopLocal + 9; y < Math.floor(bh * 0.75); y++) {
          if (gRight[y] > rRight[y] + 5) { borderYLocal = y; break; }
        }
      }

      const scaleBot = bh - 6;
      const scaleTop = yRedTopLocal;
      const localRedRatio = (borderYLocal - yRedTopLocal) / Math.max(1, bh - yRedTopLocal);
      // Detect EASY GAUGE (red zone ~20-25% height, borderY = 80%)
      // vs ASSIST EASY GAUGE (red zone ~40-44% height, borderY = 60%)!
      const borderPct = Math.max(borderRatio, localRedRatio) >= 0.32 ? 60 : 80;
      if (endY <= borderYLocal) {
        exactGaugePct = borderPct + (100 - borderPct) * (borderYLocal - endY) / Math.max(1, borderYLocal - scaleTop);
      } else {
        exactGaugePct = Math.min(borderPct - 1, borderPct * (scaleBot - endY) / Math.max(1, scaleBot - borderYLocal));
      }
      exactGaugePct = Math.max(0, Math.min(100, exactGaugePct));
      gaugePct = Math.round(exactGaugePct);
    }
  } else {
    gaugePct = 100;
    exactGaugePct = 100.0;
  }

  // IIDX game rule:
  // - EASY / NORMAL gauge (20% red zone, borderRatio < 0.32): passing (not FAILED) guarantees >= 80% -> E-CLEAR!
  // - Only ASSIST EASY gauge (40% red zone, borderRatio >= 0.32, 60% clear line) needs curve height check (>= 79.0% -> E-CLEAR, else A-CLEAR).
  const isAssistGauge = borderRatio >= 0.32;
  const inRedZone = !isHard && (!isAssistGauge || exactGaugePct >= 79.0);

    return {borderRatio,isHard,gaugePct,exactGaugePct,inRedZone};
  }
  function quickFailed({ctx,gx1,gx2,gy2,w,h}){
  // Quick CLEAR TYPE red-FAILED check below USE OPTION
  let isFailed = false;
  try {
    const bwNorm = Math.max(0.14, (gx2 - gx1) / w);
    const gy2Norm = gy2 / h;
    const aspect = (w && h) ? (w / h) : (4 / 3);
    const vUnit = Math.min(bwNorm * aspect * 0.725, (0.985 - gy2Norm) / 1.92);
    const cx1 = Math.max(0, Math.floor((gx1 / w + 0.54 * bwNorm) * w));
    const cy1 = Math.max(0, Math.floor((gy2Norm + 0.24 * vUnit) * h));
    const cx2 = Math.min(w, Math.ceil((gx1 / w + 0.90 * bwNorm) * w));
    const cy2 = Math.min(h, Math.ceil((gy2Norm + 0.38 * vUnit) * h));
    if (cx2 > cx1 + 4 && cy2 > cy1 + 4) {
      const cpx = ctx.getImageData(cx1, cy1, cx2 - cx1, cy2 - cy1).data;
      let redOnly = 0;
      const ctot = (cx2 - cx1) * (cy2 - cy1);
      for (let i = 0; i < cpx.length; i += 4) {
        const cr = cpx[i], cg = cpx[i + 1], cb = cpx[i + 2];
        if ((cr > 110 && cr - cb > 45 && cb < 90) || (cr > 165 && cr - cg > 55 && cr - cb > 55)) redOnly++;
      }
      isFailed = redOnly / ctot > 0.024;
    }
  } catch (_) {}
    return isFailed;
  }
  function lampFromOptionGeometry(canvas,gauge) {
    const line=gauge.optionGaugeBottomLine;
    if(!line)return null;
    const {x1,x2,span,slope:kTilt,yAt:bottom}=global.IIDXResultGeometry.projectLine(line);
    const gx=Math.round(x1+span*.014),gr=gauge.independentOptionAnchor?Math.min(canvas.width-1,Math.round(x2-span*.007)):Math.round(x2-span*.007),bw=gr-gx;
    const W=canvas.width,H=canvas.height;
    const ctx=canvas.getContext("2d");
    const image=ctx.getImageData(gx,0,bw,H).data;
    const medianOf=v=>{const s=v.slice().sort((a,b)=>a-b),m=s.length>>1;return s.length?(s.length%2?s[m]:(s[m]+s[m-1])/2):0;};
    const tops=[];
    const a=Math.round(span*.43),b=Math.round(span*.68);
    for(let j=Math.floor(bw*.13);j<bw*.88;j+=2){
      for(let dy=b;dy>=a;dy--){
        const yy=Math.round(bottom(gx+j))-dy;if(yy<0||yy>=H-5)continue;
        let cnt=0;for(let i=0;i<6;i++){
          const n=((yy+i)*bw+j)*4,r=image[n],g=image[n+1],b=image[n+2];
          if(r>34&&r-g>=20&&r*10>=g*16&&g<65&&b<85)cnt++;
        }
        if(cnt>=5){tops.push(dy);break;}
      }
    }
    if(tops.length<bw*.22)return {reason:"RED_TOP_UNVERIFIED"};
    const bh=Math.round(medianOf(tops))-2;
    if(bh<20)return {reason:"HEIGHT_INVALID"};
    const boxData=new Uint8ClampedArray(bw*bh*4);
    for(let j=0;j<bw;j++){
      const by=Math.round(bottom(gx+j))-2;
      for(let yy=0;yy<bh;yy++){
        const py=by-bh+yy;
        if(py<0||py>=H)continue;
        const q=(yy*bw+j)*4,z=(py*bw+j)*4;
        boxData[q]=image[z];boxData[q+1]=image[z+1];boxData[q+2]=image[z+2];boxData[q+3]=255;
      }
    }
    let trace=null;
  // Step 2a: Distinguish Gauge Type strictly by Lower-Half background color (y = 55%..88%, x = 42%..85%)
  const lowR = [], lowG = [];
  for (let y = Math.floor(bh * 0.55); y < Math.floor(bh * 0.88); y += 2) {
    for (let x = Math.floor(bw * 0.42); x < Math.floor(bw * 0.85); x += 2) {
      const i = (y * bw + x) * 4;
      lowR.push(boxData[i]);
      lowG.push(boxData[i + 1]);
    }
  }
  const lowRMean = medianOf(lowR);
  const lowGMean = medianOf(lowG);
  const isHard = lowRMean > lowGMean + 25 && lowRMean > 32;

  // Step 2b: Self-calibrating Red Zone bounds [yRedTop .. borderY] using row medians
  const xLo = Math.floor(bw * 0.30), xHi = Math.floor(bw * 0.75);
  const midR = new Float32Array(bh);
  const midG = new Float32Array(bh);
  for (let y = 0; y < bh; y++) {
    const rRow = [], gRow = [];
    for (let x = xLo; x < xHi; x += 2) {
      const i = (y * bw + x) * 4;
      rRow.push(boxData[i]);
      gRow.push(boxData[i + 1]);
    }
    midR[y] = medianOf(rRow);
    midG[y] = medianOf(gRow);
  }

  let yRedTop = Math.floor(bh * 0.04);
  for (let y = 0; y < bh; y++) {
    if (midR[y] - midG[y] >= 18) {
      yRedTop = y;
      break;
    }
  }

  let borderY = Math.floor(bh * 0.44);
  if (!isHard) {
    for (let y = yRedTop + 9; y < bh; y++) {
      if (midG[y] > midR[y] + 5) {
        borderY = y;
        break;
      }
    }
  }
  const redZoneH = Math.max(10, borderY - yRedTop);
  const borderRatio = Number((redZoneH / Math.max(1, bh - yRedTop)).toFixed(3));

  // Step 2c: Dual-zone Continuous Curve Tracking (using median background reference)
  const midRedBg = (() => {
    const vals = [];
    const yEnd = Math.max(yRedTop + 5, borderY - 5);
    for (let y = yRedTop + 4; y < yEnd; y++) {
      for (let x = xLo; x < xHi; x += 2) {
        vals.push(boxData[(y * bw + x) * 4]);
      }
    }
    return vals.length ? medianOf(vals) : 80;
  })();

  const midGrnBg = (() => {
    const vals = [];
    for (let y = borderY + 6; y < bh - 6; y++) {
      for (let x = xLo; x < xHi; x += 2) {
        vals.push(boxData[(y * bw + x) * 4 + 1]);
      }
    }
    return vals.length ? medianOf(vals) : 32;
  })();

  let gaugePct = 65;
  let exactGaugePct = 65.0;
  if (!isHard) {
    const yScanLo = yRedTop + 2;
    const yScanHi = bh - 6;
    const lineBand = Math.max(2, Math.floor(bh * 0.012));

    const redThreshold=gauge.independentOptionAnchor?83:(Math.abs(kTilt)>=.045?135:140);
    const redContrast=gauge.independentOptionAnchor?22:(Math.abs(kTilt)>=.045?30:35);
    // Faded red curve ink has low absolute brightness; amber reflections
    // separate green and blue, unlike the actual red line.
    const isRedInk=(r,g,b,nearBorder)=>r>=redThreshold&&r-midRedBg>=redContrast&&
      (!gauge.independentOptionAnchor||(r-Math.max(g,b)>=29&&Math.abs(g-b)<=25))&&
      (!nearBorder||r-Math.max(g,b)>=45);
    const legacy=(()=>{
    function legacyLineY(x) {
      let bestY = null, bestV = 60.0;
      for (let y = yScanLo; y < yScanHi; y++) {
        const nearBorder = Math.abs(y - borderY) <= lineBand;
        const i = (y * bw + x) * 4;
        const pr = boxData[i], pg = boxData[i + 1], pb = boxData[i + 2];
        const gV = pg - Math.max(pr, pb) + (pg - midGrnBg);
        const rV = pr - Math.max(pg, pb) + (pr - midRedBg);
        // Only skip the faint border divider for green/weak pixels; a bright red curve
        // sitting right at 80% (on/just above borderY) must still be tracked!
        if (!nearBorder && pg >= 90 && pg - midGrnBg >= 28 && pg >= pr && pg >= pb - 5 && gV >= bestV) {
          bestY = y;
          bestV = gV;
        }
        if (isRedInk(pr,pg,pb,nearBorder) && rV >= bestV) {
          bestY = y;
          bestV = rV;
        }
      }
      return bestY;
    }

    const linePts = {};
    const xs = [];
    for (let x = bw - 2; x > Math.floor(bw * 0.5); x--) {
      const ly = legacyLineY(x);
      if (ly !== null) {
        linePts[x] = ly;
        xs.push(x);
      }
    }

    let endY = null;
    let endX = bw - 4;
    const stepTol = Math.max(10, bh * 0.14);
    for (const x of xs) {
      // Check stepwise continuity leftward (allows steep last-second climbs/drops to 100% or 0%
      // without skipping back to an earlier flat valley, while still rejecting isolated 1px border noise!)
      const chain = [linePts[x]];
      let prevY = linePts[x];
      for (let xx = x - 1; xx >= Math.max(0, x - 6) && chain.length < 4; xx--) {
        if (linePts[xx] !== undefined && Math.abs(linePts[xx] - prevY) <= stepTol) {
          chain.push(linePts[xx]);
          prevY = linePts[xx];
        }
      }
      if (chain.length >= 3) {
        // Use the rightmost 2-3 pixels so a steep final climb isn't pulled down by earlier points
        const tip = chain.slice(0, Math.min(3, chain.length)).sort((a, b) => a - b);
        endY = tip[Math.floor(tip.length / 2)];
        endX = x;
        break;
      }
    }

      return {endY,endX};
    })();
    // Trace a thin, connected colored ridge near the right frame. A bright
    // reflection or rim segment must not win just because it is farther right.
    function linePeaks(x) {
      const values = [];
      for (let y = yScanLo; y < yScanHi; y++) {
        const nearBorder = Math.abs(y - borderY) <= lineBand;
        const i = (y * bw + x) * 4;
        const pr = boxData[i], pg = boxData[i + 1], pb = boxData[i + 2];
        const gV = pg - Math.max(pr, pb) + (pg - midGrnBg);
        const rV = pr - Math.max(pg, pb) + (pr - midRedBg);
        const red = isRedInk(pr,pg,pb,nearBorder);
        const green = !nearBorder && pg >= 90 && pg - midGrnBg >= 28 && pg >= pr && pg >= pb - 5;
        const v = Math.max(green ? gV : 0, red ? rV : 0);
        if (v < 60) continue;
        const redWinner=red&&(!green||rV>=gV), k=redWinner?0:1;
        const d=Math.max(3,Math.round(bh*.018));
        const expected=boxData[i+k];
        const above=boxData[(Math.max(0,y-d)*bw+x)*4+k];
        const below=boxData[(Math.min(bh-1,y+d)*bw+x)*4+k];
        const chroma=redWinner?pr-Math.max(pg,pb):pg-Math.max(pr,pb);
        // True line ink is both chromatic and brighter than the image a few
        // pixels above AND below. Broad glow and silver rim are not ridges.
        const contrast=expected-Math.max(above,below);
        if(chroma<(redWinner?27:9) || contrast<6)continue;
        values.push({y,v:.28*v+.80*contrast+.40*chroma});
      }
      // One peak per ridge; suppress adjacent antialiased pixels but retain
      // separate candidate ridges in the same column.
      const peaks=[];
      for (const k of values.sort((a,b)=>b.v-a.v)) {
        if (!peaks.some(z=>Math.abs(z.y-k.y)<=Math.max(2, Math.floor(bh*.014)))) peaks.push(k);
        if (peaks.length>=5) break;
      }
      return peaks;
    }
    const lookBack=Math.max(12,Math.round(bw*.055));
    const maxStep=Math.max(4,bh*.045);
    const flatEnough=Math.max(2,bh*.022);
    const minX=Math.max(0,Math.floor(bw*.86)-lookBack);
    const ridges=new Map;
    const links=new Map;
    for(let x=minX;x<bw-1;x++){
      const peaks=linePeaks(x);
      ridges.set(x,peaks);
      for(const node of peaks){
        node.x=x; node.n=1;node.sum=Math.min(3,node.v/45);node.prev=null;
        for(let gap=1;gap<=3;gap++){
          for(const prev of ridges.get(x-gap)||[]){
            const dy=Math.abs(node.y-prev.y);
            if(dy>maxStep*gap)continue;
            const score=prev.sum+Math.min(3,node.v/45)+1-dy/(flatEnough*gap)*.7-(gap-1)*1.4;
            if(score>node.sum){node.prev=prev;node.n=prev.n+1;node.sum=score;}
          }
        }
      }
      links.set(x,peaks);
    }
    let endY=null,endX=bw-4;
    const endings=[];
    for(let x=bw-2;x>=Math.floor(bw*.92);x--){
      const choices=(links.get(x)||[]).map(tip=>{
        const chain=[];for(let p=tip;p&&x-p.x<=lookBack;p=p.prev)chain.push(p);
        return {tip,chain};
      }).filter(q=>q.chain.length>=Math.max(8,Math.round(lookBack*.60))
        && x-q.chain.at(-1).x>=Math.max(9,lookBack*.68));
      if(!choices.length)continue;
      for(const choice of choices){
        const {chain,tip}=choice;
        const score=chain.reduce((sum,n)=>sum+Math.min(125,n.v),0) / lookBack
          + 1.1*(tip.x-(bw-2));
        endings.push({...choice,score});
      }
    }
    const winning=endings.sort((a,b)=>b.score-a.score)[0];
    if(winning){
      const endpointPaths=endings.filter(q=>Math.abs(q.tip.y-winning.tip.y)<Math.max(4,bh*.033)
        && q.score>=winning.score-5);
      const end=endpointPaths.sort((a,b)=>b.tip.x-a.tip.x||b.score-a.score)[0]||winning;
      endY=medianOf(end.chain.slice(0,3).map(n=>n.y));
      endX=end.tip.x;
    }


    const upperWallMargin=Math.max(5,Math.floor(bh*.026));
    const onUpperWall=y=>y!==null && y<=yRedTop+upperWallMargin;
    // When a straight ridge is flush with the upper wall and a second
    // strong, separate ridge reaches the right border, the wall can be the
    // brighter of the two after phone resampling. Require usable curve
    // evidence before preferring anything below that border.
    const wallFlat=winning && onUpperWall(winning.tip.y) &&
      winning.chain.every(n=>n.y<=yRedTop+Math.max(3,bh*.014));
    const inner=wallFlat?endings.find(q=>q.tip.x>=bw-Math.max(5,Math.round(bw*.012)) &&
      q.tip.y>=yRedTop+bh*.10 && q.tip.y<bh*.88 &&
      q.score>=winning.score*.86 && q.chain.length>=Math.round(lookBack*.75)):null;
    if(inner){
      endY=medianOf(inner.chain.slice(0,3).map(n=>n.y));
      endX=inner.tip.x;
    }else if(endY===null || (legacy.endY!==null && onUpperWall(endY)!==onUpperWall(legacy.endY))){
      endY=legacy.endY;endX=legacy.endX;
    }

    if (endY !== null) {
      trace={endX,endY};
      // Measure top red-zone edge and red/green divider AT THE EXACT SAME right-edge column (endX)
      // so camera tilt cancels out completely (0px tilt error on 78% vs 80% ASSIST EASY borderlines!).
      const rx1 = Math.max(0, endX - Math.max(12, Math.floor(bw * 0.08)));
      const rx2 = Math.min(bw, endX + 4);
      let yRedTopLocal = yRedTop;
      let borderYLocal = borderY;
      if (rx2 - rx1 >= 4) {
        const rRight = new Float32Array(bh);
        const gRight = new Float32Array(bh);
        for (let y = 0; y < bh; y++) {
          const rArr = [], gArr = [];
          for (let x = rx1; x < rx2; x++) {
            const idx = (y * bw + x) * 4;
            rArr.push(boxData[idx]);
            gArr.push(boxData[idx + 1]);
          }
          rRight[y] = medianOf(rArr);
          gRight[y] = medianOf(gArr);
        }
        for (let y = 0; y < Math.floor(bh * 0.35); y++) {
          if (rRight[y] - gRight[y] >= 18) { yRedTopLocal = y; break; }
        }
        for (let y = yRedTopLocal + 9; y < Math.floor(bh * 0.75); y++) {
          if (gRight[y] > rRight[y] + 5) { borderYLocal = y; break; }
        }
      }

      const scaleBot = bh - 6;
      const scaleTop = yRedTopLocal;
      const localRedRatio = (borderYLocal - yRedTopLocal) / Math.max(1, bh - yRedTopLocal);
      // Detect EASY GAUGE (red zone ~20-25% height, borderY = 80%)
      // vs ASSIST EASY GAUGE (red zone ~40-44% height, borderY = 60%)!
      Object.assign(trace,{yRedTopLocal,borderYLocal,localRedRatio,scaleBot});
      const borderPct = Math.max(borderRatio, localRedRatio) >= 0.32 ? 60 : 80;
      trace.borderPct=borderPct;
      if (endY <= borderYLocal) {
        exactGaugePct = borderPct + (100 - borderPct) * (borderYLocal - endY) / Math.max(1, borderYLocal - scaleTop);
      } else {
        exactGaugePct = Math.min(borderPct - 1, borderPct * (scaleBot - endY) / Math.max(1, scaleBot - borderYLocal));
      }
      exactGaugePct = Math.max(0, Math.min(100, exactGaugePct));
      gaugePct = Math.round(exactGaugePct);
    }
  } else {
    gaugePct = 100;
    exactGaugePct = 100.0;
  }

  // IIDX game rule:
  // - EASY / NORMAL gauge (20% red zone, borderRatio < 0.32): passing (not FAILED) guarantees >= 80% -> E-CLEAR!
  // - Only ASSIST EASY gauge (40% red zone, borderRatio >= 0.32, 60% clear line) needs curve height check (>= 79.0% -> E-CLEAR, else A-CLEAR).
  const isAssistGauge = borderRatio >= 0.32;
  const inRedZone = !isHard && (!isAssistGauge || exactGaugePct >= 79.0);


    if(!trace || bw-trace.endX>Math.max(12,bw*.075))return {reason:isHard?"HARD_OR_RED_GEOMETRY_WITHOUT_ENDPOINT":"RIGHT_ENDPOINT_UNVERIFIED",bw,bh,...trace,exactGaugePct:null,borderRatio};
    const x=gx+trace.endX, y=bottom(x)-2-bh;
    const box=[[gx,bottom(gx)-2-bh],[gr,bottom(gr)-2-bh],[gr,bottom(gr)-2],[gx,bottom(gx)-2]];
    return {...trace,exactGaugePct,gaugePct,borderRatio,bw,bh,isHard,box,sourceEnd:[x,y+trace.endY],sourceDivider:[x,y+trace.borderYLocal],sourceTop:[x,y+trace.yRedTopLocal],
      sufficientlyRed:tops.length,curvePanel:borderRatio>=.32?"ASSIST":"EASY"};
  }

  function prepare({canvas,gauge,optionAnchor,recovered,cropDebug,debugRect,gx1,gy2,bw,vUnit,clamp}){
    const clrRect = {
      x1: clamp(gx1 + 0.54 * bw), y1: clamp(gy2 + 0.24 * vUnit),
      x2: clamp(gx1 + 0.90 * bw), y2: clamp(gy2 + 0.38 * vUnit)
    };
    // The ordinary 2P photo path has its own independently measured orange
    // option stripe too. Use its rails to crop the actual CLEAR TYPE text,
    // not the axis-aligned region that can include red background.
    const rightPhoto=optionAnchor?.candidate?.side==="2P";
    const clearFit=recovered||rightPhoto?window.IIDXResultGeometry.fitOptionAnchoredScore(canvas,rightPhoto?optionAnchor.gauge:gauge,true):null;
    if(clearFit&&cropDebug){
      cropDebug.regions.push({name:"CLEAR TYPE · measured rails",color:"lime",points:clearFit.points});
      cropDebug.clearRails=clearFit.rails;
    } else if(!recovered)debugRect("CLEAR TYPE", clrRect, "green");
    return {clrRect,clearFit};
  }
  async function read({canvas,gauge,optionAnchor,recovered,hasAscr,worker,recognizeRegion,checkpoint,cropDebug,clrRect,clearFit}){
    let forcedFail=false, measuredClear=null;
    const nativeLamp=clearFit?window.IIDXMachineLamp?.read(clearFit.canvas):null;
    if(nativeLamp){
      measuredClear=nativeLamp;forcedFail=nativeLamp==="FAILED";
      if(cropDebug)cropDebug.clearText=`整字模板：${nativeLamp}`;
    }else if(clearFit){
      const r=await recognizeRegion(worker,clearFit.canvas,{x1:0,y1:0,x2:1,y2:1},4);
      const text=r.text.trim().toUpperCase().replace(/[^A-Z]/g,"");
      let retry="", warm=false;
      if(text!=="FAILED"&&text!=="ACLEAR"){
        const c=clearFit.canvas, z=c.getContext("2d"), data=z.getImageData(0,0,c.width,c.height);
        const newCan=document.createElement("canvas");newCan.width=c.width;newCan.height=c.height;
        const dst=newCan.getContext("2d");
        const rows=new Uint16Array(c.height);const cols=new Uint16Array(c.width);
        let redPixels=0;
        for(let i=0;i<data.data.length;i+=4){
          const r=data.data[i],g=data.data[i+1],b=data.data[i+2];
          if((r>110&&r-b>45&&b<90)||(r>165&&r-g>55&&r-b>55))redPixels++;
        }
        warm=redPixels/(c.width*c.height)>.01;
        for(let i=0;i<data.data.length;i+=4){
          const [r,g,b]=[data.data[i],data.data[i+1],data.data[i+2]];
          const rgbRed=r>=125&&r-g>=33&&r-b>=18;
          const violet=b>=125&&b-g>=16&&r>=92;
          const isText=warm?rgbRed:violet;
          if(isText){rows[Math.floor(i/4/c.width)]++;cols[(i/4)%c.width]++;}
          data.data[i]=data.data[i+1]=data.data[i+2]=isText?0:255;
        }
        dst.putImageData(data,0,0);
        const pad=document.createElement("canvas");pad.width=c.width*4+32;pad.height=c.height*4+32;
        const pix=pad.getContext("2d");pix.fillStyle="white";pix.fillRect(0,0,pad.width,pad.height);
        pix.imageSmoothingEnabled=false;pix.drawImage(newCan,16,16,c.width*4,c.height*4);
        await worker.setParameters({tessedit_pageseg_mode:"7",tessedit_char_whitelist:"ABCDEFGHIJKLMNOPQRSTUVWXYZ-"});
        try{retry=(await worker.recognize(pad)).data.text.trim().toUpperCase().replace(/[^A-Z]/g,"");}
        finally{await worker.setParameters({tessedit_pageseg_mode:"6",tessedit_char_whitelist:""});}
      }
      if(cropDebug)cropDebug.clearText=[text,retry].filter(Boolean).join(" | ");
      forcedFail=text==="FAILED"||retry==="FAILED"||(warm&&/^(?:AILED|FALED)$/.test(retry));
      measuredClear=forcedFail?"FAILED":text==="ACLEAR"||retry==="ACLEAR"?"A-CLEAR":null;
    }
    await checkpoint("测量血条末端与推定底灯");
    const geometryLamp=(recovered||optionAnchor?.independentRight)?lampFromOptionGeometry(canvas,gauge):null;
    if(optionAnchor?.independentRight&&geometryLamp?.sourceEnd){gauge.border_80_ratio=geometryLamp.borderRatio;gauge.is_hard=geometryLamp.isHard;gauge.gauge_pct=geometryLamp.exactGaugePct;}
    if(cropDebug)cropDebug.lampProbe=geometryLamp;
    // A confirmed printed marker outranks any color-area heuristic.
    const anchoredAssistPhoto=hasAscr&&Boolean(recovered||optionAnchor?.candidate?.side==="2P");
    // A-SCR always prints A-CLEAR or FAILED. If neither word is proved,
    // leave the lamp unknown instead of accepting red background pixels.
    const markerMissing=anchoredAssistPhoto&&!measuredClear;
    const isFailed = measuredClear?measuredClear==="FAILED":markerMissing?false:recovered?forcedFail:detectClearTypeFailed(canvas, clrRect);
    gauge.is_failed=markerMissing?null:isFailed;
    const resultPanel = optionAnchor?.independentRight&&!geometryLamp?.sourceEnd?"UNKNOWN":gauge.is_hard
      ? "HARD"
      : (gauge.has_gauge
        ? ((typeof gauge.border_80_ratio === "number" && gauge.border_80_ratio >= 0.32) ? "ASSIST" : "EASY")
        : "UNKNOWN");
    const trueLamp = (window.IIDXLampRules && typeof window.IIDXLampRules.resolveTrueLamp === "function")
      ? window.IIDXLampRules.resolveTrueLamp({
          isFailed,
          displayedLamp: isFailed ? "FAILED" : "A-CLEAR",
          resultPanel,
          assistGaugePct: typeof gauge.gauge_pct === "number" ? gauge.gauge_pct : -1,
        })
      : (isFailed ? "FAILED" : (gauge.is_hard ? "H-CLEAR" : (gauge.in_red_zone ? "E-CLEAR" : "A-CLEAR")));
    const displayedLamp = isFailed ? "FAILED" : (hasAscr ? "A-CLEAR" : trueLamp);

    const finalDisplayed=markerMissing?null:recovered?measuredClear:displayedLamp;
    const finalTrue=markerMissing?null:recovered?(forcedFail?"FAILED":geometryLamp?.sourceEnd&&measuredClear?window.IIDXLampRules.resolveTrueLamp({
          isFailed:false,displayedLamp:measuredClear,resultPanel:geometryLamp.curvePanel,assistGaugePct:geometryLamp.exactGaugePct
        }):null):trueLamp;
    return {displayed:finalDisplayed,trueLamp:finalTrue,safeToSubmit:!markerMissing&&(!optionAnchor?.independentRight||isFailed||Boolean(geometryLamp?.sourceEnd)),
      debugMessage:markerMissing?"CLEAR TYPE 未能确认，拒绝自动存分。":recovered?"独立选项条锚点；EX 与五判分开读取。":`结算灯：显示 ${displayedLamp} → 真灯 ${trueLamp} (Gauge ${gauge.gauge_pct}%)`};
  }
  global.IIDXResultLamp={prepare,read,readGaugeCurve,quickFailed};
})(window);
