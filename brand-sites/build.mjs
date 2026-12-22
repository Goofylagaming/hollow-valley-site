import { mkdir, writeFile, rm, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('./dist/', import.meta.url));
import { socialLinks, socialStyles } from './social-links.mjs';
import { studioNav, studioStyles, studioHome, websitesPage } from './studio-pages.mjs';
import { hollowValleyRobots, hollowValleySitemap, studioDescription, studioHomeHead, websitesAfter, websitesDescription, websitesHead } from './studio-conversion.mjs';
import { showBusinessServices, businessRoutes } from './business-visibility.mjs';
import { primalboundHome, primalboundPress, primalboundStyles, primalboundWorld } from './primalbound-home.mjs';
import { homeSeo, worldSeo, webAboutSeo, webAbout, robotsProduction, sitemap, llms } from './primalbound-seo.mjs';
import { cp } from 'node:fs/promises';
const production=process.argv.includes('--production');
const release = 'https://github.com/Goofylagaming/primalbound-downloads/releases';
// Public play links use the stable branded gateway; its deployment is verified separately.
const game = 'https://primalboundgame.com/web/';
// Only the static fallback landing page needs an alternate origin to avoid a self-link.
const hostedGame = 'https://primalbound-cloud-preview.onrender.com/';
const css = socialStyles + `:root{color-scheme:dark;--bg:#111b18;--ink:#f3efdf;--muted:#bdc8bc;--line:#425047;--accent:#d4e78d}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.7 system-ui,sans-serif}a{color:inherit;text-underline-offset:5px}a:hover{color:var(--accent)}:focus-visible{outline:3px solid var(--accent);outline-offset:5px}.skip{position:absolute;left:-9999px}.skip:focus{left:20px;top:10px;background:var(--bg);z-index:5}.notice{text-align:center;font-size:12px;letter-spacing:.14em;background:#d4e78d;color:#172116;padding:7px}header,main,footer{max-width:1240px;margin:auto;padding:26px 40px}header{display:flex;justify-content:space-between;align-items:center;gap:20px;border-bottom:1px solid var(--line)}.brand{text-decoration:none;font-size:18px;font-weight:750;letter-spacing:.12em}nav{display:flex;gap:25px;flex-wrap:wrap;font-size:14px}nav a{text-decoration:none}.hero{padding:95px 0 85px;position:relative}.eyebrow{font-size:12px;letter-spacing:.22em;text-transform:uppercase;color:var(--accent)}h1{font:normal clamp(46px,7.4vw,100px)/1.04 Georgia,serif;letter-spacing:-.04em;max-width:920px;margin:24px 0}h2{font:normal clamp(29px,3vw,42px)/1.2 Georgia,serif}h3{font-size:21px}p{max-width:680px;color:var(--muted)}.lead{font-size:20px;max-width:610px}.actions{display:flex;gap:14px;flex-wrap:wrap;margin:30px 0}.button{display:inline-block;background:var(--accent);color:#172116;padding:13px 22px;text-decoration:none;font-weight:650;font-size:14px}.button:hover{background:#eef5cb;color:#172116}.secondary{background:transparent;color:var(--ink);border:1px solid var(--line)}.grid{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin:35px 0 70px}.card{border-top:1px solid var(--line);padding:25px 0}.number{font-size:12px;color:var(--accent);letter-spacing:.15em}.landscape{height:200px;position:relative;overflow:hidden;background:radial-gradient(circle at 72% 20%,#d8dfa4 0 22px,transparent 23px),linear-gradient(#6f897b,#203c35);margin:30px 0}.landscape:before,.landscape:after{content:'';position:absolute;inset:20% -5% -10%;background:#304c42;clip-path:polygon(0 80%,22% 20%,35% 62%,58% 0,75% 58%,91% 24%,100% 100%,0 100%)}.landscape:after{inset:45% -5% -10%;background:#172d25;transform:scaleX(-1)}.label{position:absolute;bottom:12px;left:18px;z-index:1;font-size:11px;letter-spacing:.12em}.section{border-top:1px solid var(--line);padding:35px 0}.studio{--bg:#eeeae0;--ink:#202e29;--muted:#505f58;--line:#bfc8bd;--accent:#365b48;color-scheme:light}.studio .notice{background:#294936;color:#fff}.studio .button{background:#294936;color:#fff}.studio .secondary{background:transparent;color:#294936}.studio .landscape{height:270px}footer{border-top:1px solid var(--line);display:flex;justify-content:space-between;gap:20px;font-size:13px;padding-bottom:40px}ul{padding-left:22px;color:var(--muted)}.crumb{font-size:13px}.wiki{max-width:800px;margin-bottom:80px}.wiki section{border-top:1px solid var(--line);padding:15px 0}code{overflow-wrap:anywhere} @media(max-width:650px){header,main,footer{padding:22px}header,footer{flex-direction:column;align-items:flex-start}.hero{padding:55px 0}.grid{grid-template-columns:1fr;gap:5px;margin-bottom:35px}nav{gap:18px}.lead{font-size:18px}h1{font-size:52px}.landscape{height:150px}}`;
const button=(href,text,secondary=false)=>`<a class="button ${secondary?'secondary':''}" href="${href}">${text} ↗</a>`;
const art='<div class="landscape" role="img" aria-label="Stylised illustration of layered mountain valleys"><span class="label">A WORLD WORTH EXPLORING · BRAND ILLUSTRATION</span></div>';
function shell(title,body,studio=false,extras={}){const description=extras.description||(studio?(showBusinessServices?'Managed websites for local businesses: AUD $500 setup + AUD $50/month. No meeting required. Queensland-built games and digital tools by Hollow Valley Studios.':studioDescription):'Discover Primalbound World and Primalbound Web, downloads and separate player guides.');return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${production?'':'<meta name="robots" content="noindex,nofollow">'}<meta name="description" content="${description}"><title>${title}</title>${extras.head||''}${studio?'':'<link rel="icon" type="image/png" sizes="32x32" href="/media/logo/favicon-32.png"><link rel="icon" type="image/png" sizes="512x512" href="/media/logo/favicon-512.png"><link rel="apple-touch-icon" href="/media/logo/favicon-180.png">'}<link rel="stylesheet" href="/style.css${studio?'?v=20261112-managed':'?v=20261217-logo'}"></head><body class="${studio?'studio':''}"><a class="skip" href="#main">Skip to content</a>${production?'':'<div class="notice">STAGING PREVIEW · NOT THE PRODUCTION WEBSITE</div>'}<header><a class="brand" href="/">${studio?'HOLLOW VALLEY / STUDIOS':'<img class="brand-logo" src="/media/logo/header.png" alt="Primalbound World" width="640" height="123">'}</a><nav aria-label="Main navigation">${studio?studioNav:'<a href="/world/">World</a><a href="/web/">Web</a><a href="/web/wiki/">Web wiki</a><a href="/#roadmap">Roadmap</a><a href="/patch-notes/">Patch notes</a><a href="/press/">Press kit</a>'}</nav></header><main id="main">${body}</main><footer><span>${studio?'Hollow Valley Studios':'Primalbound · Hollow Valley Studios'}</span><span>${studio?(showBusinessServices?'Games, websites & digital tools · Queensland':'Independent game studio · Queensland'):'Independent worlds. Shared curiosity.'}</span>${studio?'<a href="/merch/">Merch</a><a href="https://vh3y7t-a0.myshopify.com/">Shop</a>':''}${studio?socialLinks:""}</footer>${extras.after||''}</body></html>`;}
const pages = {
'primalbound/index.html':shell(homeSeo.title,primalboundHome,false,{description:homeSeo.description,head:homeSeo.head}),
'primalbound/press/index.html':shell('Primalbound World — Press kit',primalboundPress,false,{description:'Press kit for Primalbound World: fact sheet, description, trailer, screenshots and logo.'}),
'primalbound/world/index.html':shell(worldSeo.title,primalboundWorld,false,{description:worldSeo.description,head:worldSeo.head}),
// Served live only once the /web/* gateway exempts /web/about/ (see primalbound-seo.mjs).
'primalbound/web/about/index.html':shell(webAboutSeo.title,webAbout,false,{description:webAboutSeo.description,head:webAboutSeo.head}),
'primalbound/web/index.html':shell('Primalbound Web — Continue playing',`<section class="hero"><div class="eyebrow">Primalbound Web / Browser game</div><h1>Your team.<br>Your next chapter.</h1><p class="lead">Continue your adventure in Primalbound Web.</p><div class="actions">${button(hostedGame,'Open hosted game fallback')}${button('/web/wiki/','Read the Web guide',true)}</div></section><section class="section"><h2>Keep your progress.</h2><p>The normal play address is primalboundgame.com/web/. This static fallback page opens the matching hosted game only when the branded gateway is unavailable. Sign in with your existing Web account; device-only saves belong to their original browser address, so retain a JSON backup before changing addresses. World and Web progress remains separate.</p></section>`),
'hollow-valley/index.html':shell(showBusinessServices?'Hollow Valley Studios — Games, websites & digital tools':'Hollow Valley Studios — Home of Primalbound',studioHome,true,{head:studioHomeHead}),
'hollow-valley/websites/index.html':shell('Managed Business Websites in Queensland | Hollow Valley Studios',websitesPage,true,{description:websitesDescription,head:websitesHead,after:websitesAfter})
};
for(const platform of ['world','web']){const world=platform==='world';pages[`primalbound/${platform}/wiki/index.html`]=shell(`Primalbound ${world?'World':'Web'} — Wiki`, `<div class="hero"><a class="crumb" href="/${platform}/">← Primalbound ${world?'World':'Web'}</a><div class="eyebrow">Player guide / Foundation edition</div><h1>${world?'World field guide.':'Web player guide.'}</h1><p class="lead">A starting point for ${world?'the Windows desktop playtest':'the browser game'}. This guide covers verified essentials; detailed gameplay reference pages are still being prepared.</p></div><div class="wiki"><nav aria-label="Guide contents"><a href="#start">Getting started</a><a href="#progress">Your progress</a><a href="#help">Help & updates</a></nav><section id="start"><h2>Getting started</h2><p>${world?'Download the Windows ZIP from the official public release, extract the entire archive and run PrimalboundLauncher.exe. Read PLAYTEST.txt for version-specific controls and known limits.':'Open Primalbound Web on Hollow Valley Isle. Use the game’s own account and save options. This website is a guide and does not hold player data.'}</p></section><section id="progress"><h2>Your progress</h2><p>${world?'Check the release notes for save compatibility before upgrading and retain a backup of your existing saves. Follow the launcher and PLAYTEST.txt instructions for the specific build.':'Use the save tools inside Primalbound Web to manage your progress and download personal backups. This guide does not change your game or saves.'}</p><p>World and Web are separate games. Do not assume that accounts, items or saves transfer between them.</p></section><section id="help"><h2>Help & updates</h2><p>${world?`<a href="${release}">Official release notes and downloads</a>`:`<a href="${game}">Open the current browser game</a>`}</p><p><a href="mailto:support@primalboundgame.com">Contact Primalbound support</a>. Include the game version and a description of the problem; never send your password.</p></section></div>`);}
await rm(root,{recursive:true,force:true});
for(const [path,html] of Object.entries(pages)){await mkdir(root+path.slice(0,path.lastIndexOf('/')),{recursive:true});await writeFile(root+path,html);}
for(const site of ['primalbound','hollow-valley']){await writeFile(root+site+'/style.css',css+(site==='hollow-valley'?studioStyles:primalboundStyles));const robots=site==='hollow-valley'&&production?hollowValleyRobots:production?robotsProduction:'User-agent: *\nDisallow: /\n';await writeFile(root+site+'/robots.txt',robots);await writeFile(root+site+'/404.html',shell('Page not found','<section class="hero"><h1>That trail ends here.</h1><p>We could not find this page.</p><a href="/">Return home →</a></section>',site==='hollow-valley'));}
await writeFile(root+'hollow-valley/sitemap.xml',hollowValleySitemap);
await writeFile(root+'primalbound/sitemap.xml',sitemap);
await writeFile(root+'primalbound/llms.txt',llms);
// Trailer, screenshots and logo for the Primalbound home page and press kit.
await cp(fileURLToPath(new URL('./primalbound-media/', import.meta.url)),root+'primalbound/media/',{recursive:true});
console.log('Built two isolated static sites; no dependencies, secrets or game services.');
// Overlay the full player handbooks without replacing the existing brand pages.
await import('./publish-wikis.mjs');
// Isolated Studios merch route; no changes to Primalbound pages or game services.
await import('./publish-merch.mjs');

// Publish hidden interactive HVS showcase demo.
await import('./publish-showcase-v6.mjs');

// Public HVS GigMatch musician / venue concept demo.
await import('./publish-gigmatch.mjs');

// Public HVS Tradie AI Business Assistant demo.
await import('./publish-tradie.mjs');

// Public HVS council/facilities Service Triage concept demo.
await import('./publish-council.mjs');

await import('./publish-daymark.mjs');

// Business services are hidden for now: move their built pages out of the
// published folder into dist/hidden-business/ so they stay ready to move to
// another domain later. See business-visibility.mjs.
if(!showBusinessServices){
  const hidden=root+'hidden-business/';
  await mkdir(hidden,{recursive:true});
  for(const route of businessRoutes)await rename(root+'hollow-valley/'+route,hidden+route);
  console.log('Business services hidden: moved '+businessRoutes.join(', ')+' to dist/hidden-business/.');
}
