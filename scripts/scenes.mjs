// Offline demo artwork. Regeneration only, no tools needed to build the HAP.
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
const folder='entry/src/main/resources/rawfile'
mkdirSync(folder,{recursive:true})
const palettes=[
  ['#466991','#ffb175','#fff2b1','#74859c','#425971','#1c3c50','#e58262'],
  ['#4b9da5','#feebc1','#fff7d6','#7fb4a7','#347f79','#104850','#54a29c'],
  ['#7d95bf','#f7c1ba','#ffe5cb','#9296b1','#535e8e','#303e68','#839eca'],
  ['#6e8583','#f1e3bb','#FFF3C7','#a3ad92','#516e57','#173a38','#718c80'],
  ['#749bb6','#e6eeef','#ffffff','#b8c7d5','#71889e','#4c6277','#8faabc'],
  ['#c7513c','#ffbb74','#ffe69b','#ca7452','#a24332','#542a32','#df7a49']
]
function scene(i,t=0) {
  const [sky,haze,sun,far,mid,dark,lake]=palettes[i]
  const x=[640,285,445,610,385,285][i]+35*t
  const y=[265,285,305,158,210,300][i]+48*t
  const size=[81,64,97,55,60,119][i]
  const shore=410+i*12
  let s='<svg xmlns="http://www.w3.org/2000/svg" width="960" height="720"><defs><linearGradient id="s" x2="0" y2="1"><stop stop-color="'+sky+'"/><stop offset="1" stop-color="'+haze+'"/></linearGradient><linearGradient id="l" x2="0" y2="1"><stop stop-color="'+haze+'"/><stop offset=".5" stop-color="'+lake+'"/><stop offset="1" stop-color="'+mid+'"/></linearGradient></defs>'
  s+='<rect width="960" height="520" fill="url(#s)"/><circle cx="'+x+'" cy="'+y+'" r="'+size+'" fill="'+sun+'"/>'
  const wave=(p,a)=>Math.sin(p*.012+a+i)*.57+Math.sin(p*.024+3*i+a)*.24+Math.sin(p*.04+a)*.10+Math.sin(p*.11)*.05
  for(let j=0;j<3;j++){
    let d='M0 540'
    for(let z=0;z<=960;z+=4) {
      const peaks=(i===3||i===4||i===1)?1.55:1
      const edge=(z-x)/600
      d+='L'+z+' '+(shore+30*j-65+(j===2?30:0)+wave(z,j*3)*78*peaks-edge*edge*225*peaks).toFixed(1)
    }
    s+='<path d="'+d+'L960 550H0Z" fill="'+[far,mid,dark][j]+'"/>'
  }
  s+='<rect y="'+shore+'" width="960" height="350" fill="url(#l)"/>'
  for(let n=0;n<125;n++) {
    const k=(n*97)%257, w=(n*41%72)+8
    const dx=(n%4===0?n*37%940:x+Math.sin(n*13.22+t*5)*(32+k*.33))
    s+='<rect x="'+(dx-w*.5)+'" y="'+(k+shore)+'" width="'+w+'" height="2.6" rx="1" fill="'+sun+'" opacity="'+(.14+.6*(1-k/260))+'"/>'
  }
  for(let n=0;n<5;n++){
    const bx=150+53*n+132*t+i*12, by=133+Math.cos(n*2)*24-15*t
    const flap=9+6*Math.sin(t*26+n)
    s+='<path d="M'+bx+' '+by+'q11 -1 19 '+flap+' q8 -12 19 -11" fill="none" stroke="'+dark+'" stroke-linecap="round" stroke-width="3.5"/>'
  }
  if (i===2 || i===0 || i===5) {
    s+='<g transform="translate('+(210+i*70+90*t)+' '+(shore+96+4*Math.cos(9*t))+')"><path d="M-34 0H42L27 10H-22Z" fill="'+dark+'"/><path d="M-3 -89V-6H-34Z" fill="#fff2da"/><path d="M2 -68V-6H31Z" fill="'+sun+'"/></g>'
  }
  s+='<g transform="'+(i%2?'translate(960) scale(-1 1)':'')+'"><path d="M0 480q90 85 240 137L597 720H0Z" fill="'+dark+'"/>'
  for(let k=0;k<18;k++){
    const px=k*20, py=528+px*.48, h=(1-px/530)*(144+70*Math.cos(k*23))
    s+='<path d="M'+px+' '+(py-h)+'l-'+h*.16+' '+h+'h'+h*.32+'Z" fill="'+dark+'"/>'
  }
  return s+'</g></svg>'
}
function render(i,t) {return execFileSync('rsvg-convert',[],{input:scene(i,t),maxBuffer:1024*1024*3})}
function encode(name,frames) {
  const video=frames.length>1
  const args=['-loglevel','error','-y','-f','image2pipe','-framerate','24','-i','-',...(video?['-vcodec','libx264','-pix_fmt','yuv420p','-crf','18','-movflags','+faststart']:['-q:v','2','-frames:v','1','-update','1']),folder+'/'+name]
  execFileSync('/opt/homebrew/bin/ffmpeg',args,{input:Buffer.concat(frames)})
}
for(let i=0;i<6;i++)encode('scene'+(i+1)+'.jpg',[render(i,0)])
for(const [i,n,name] of [[0,144,'sun.mp4'],[2,72,'tide.mp4']])encode(name,Array.from({length:n},(_,j)=>render(i,j/n)))
