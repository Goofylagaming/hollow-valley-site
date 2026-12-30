// primalboundgame.com: the game's home page and press kit.
// Fill in a link below when it exists and the button turns on by itself.
export const primalboundLinks = {
  // Steam store page, e.g. https://store.steampowered.com/app/1234567/Primalbound/
  steam: '',
  // Permanent Discord invite, e.g. https://discord.gg/yourinvite
  discord: 'https://discord.gg/x7h8gdestv',
  // Mailing-list sign-up page (Buttondown, Mailchimp, Kit...). Until then the
  // "Get updates" button opens an email to the support inbox.
  newsletter: '',
  // Playtest accounts: sign up by email, then download the tester app.
  playtest: 'https://playtest.primalboundgame.com/playtest'
};

import { roadmapSection, roadmapStyles } from './primalbound-roadmap.mjs';
const game = 'https://primalboundgame.com/web/';
const updatesMail = 'mailto:support@primalboundgame.com?subject=Keep%20me%20posted%20on%20Primalbound&body=Please%20add%20me%20to%20the%20Primalbound%20update%20list.';
const pressContact = 'contact@hollowvalleystudios.com';

const button = (href, text, secondary = false) => `<a class="button ${secondary ? 'secondary' : ''}" href="${href}">${text} ↗</a>`;
const soon = (text) => `<span class="button secondary soon" aria-disabled="true">${text}</span>`;
const steamButton = (secondary = false) => primalboundLinks.steam ? button(primalboundLinks.steam, 'Wishlist on Steam', secondary) : soon('Wishlist on Steam · page coming soon');
const discordButton = primalboundLinks.discord ? button(primalboundLinks.discord, 'Join the Discord', true) : soon('Discord · opening soon');
const playtestButton = button(primalboundLinks.playtest, 'Sign up for the playtest');
const updatesButton = button(primalboundLinks.newsletter || updatesMail, 'Get email updates', true);

export const primalboundStyles = roadmapStyles + `
.trailer{margin:10px 0 0;background:#000;border:1px solid var(--line)}.trailer video{display:block;width:100%;height:auto;aspect-ratio:16/9;background:#000}
.soon{opacity:.6;cursor:default}.soon:hover{color:var(--ink);background:transparent}
.features{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:24px;margin:30px 0 20px}.features h3{margin:8px 0}.features p{font-size:16px}
.gallery{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin:30px 0}.gallery a{display:block}.gallery img{display:block;width:100%;height:auto;aspect-ratio:16/9;object-fit:cover;border:1px solid var(--line)}
.facts{display:grid;grid-template-columns:200px 1fr;gap:8px 24px;margin:24px 0;max-width:760px}.facts dt{color:var(--accent);font-size:13px;letter-spacing:.12em;text-transform:uppercase;padding-top:3px}.facts dd{margin:0;color:var(--muted)}
.brand-logo{display:block;height:44px;width:auto}
.hero-logo{display:block;width:min(360px,75%);height:auto;margin:-40px 0 22px}
.logos{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin:24px 0}.logos figure{margin:0;border:1px solid var(--line);padding:18px;display:flex;flex-direction:column;gap:10px}.logos figure.light{background:#efe9dc}.logos img{width:100%;height:150px;object-fit:contain}.logos figcaption{font-size:14px;color:var(--muted)}.logos figure.light figcaption{color:#3b3a33}.logos figcaption a{margin-right:12px}
@media(max-width:800px){.logos{grid-template-columns:1fr}.features,.gallery{grid-template-columns:1fr}.facts{grid-template-columns:1fr;gap:2px}.facts dd{margin-bottom:12px}}
`;

const trailer = `<div class="trailer" id="trailer"><video controls preload="metadata" playsinline poster="/media/trailer-poster.jpg?v=20261230" aria-label="Primalbound World trailer"><source src="/media/primalbound-world-trailer.mp4?v=20261230" type="video/mp4">Your browser can’t play this video. <a href="/media/primalbound-world-trailer.mp4?v=20261230">Download the trailer</a>.</video></div>`;

// Screenshots, 1920x1080 in media/screenshots/. 01, 02, 07, 10, 13-15 and 17-20 are from
// version 0.11.17 (build 68), the rest from 0.11.16 (build 50). Bump shotsVersion when a file changes.
const shotsVersion = '20261230';
const shots = [
  ['01-mossjaw-alpha-fight', 'The hunter in Stormwarden armour raising a bone greatsword at the Mossjaw Alpha, a T. rex, in the Verdant Expanse'],
  ['02-triceratops-ride', 'The hunter in Riftguard armour and a cloth cape riding a Triceratops through the Verdant Expanse'],
  ['03-infernal-allosaurus-ashen', 'The Infernal Allosaurus beside the lava in the Ashen Badlands'],
  ['04-skarn', 'Skarn, a Giganotosaurus with a crown of black bone, glowing violet'],
  ['05-deepwater-spinosaurus', 'The Deepwater Spinosaurus at the water’s edge in the Drowned Delta'],
  ['06-brachiosaurus', 'A Brachiosaurus towering over the hunter on the Celestial Plateau'],
  ['07-cindra', 'The hunter facing Cindra, a horned dinosaur with a burning crown, beside the lava in the Ashen Badlands'],
  ['09-volcanic-ankylosaurus', 'The Volcanic Ankylosaurus swinging its tail in the Ashen Badlands'],
  ['10-alpha-carnotaurus', 'The hunter in Sunscar armour swinging a bone battleaxe at the Alpha Carnotaurus in the Verdant Expanse'],
  ['12-ancient-deinosuchus', 'The Ancient Deinosuchus in the shallows of the Drowned Delta'],
  ['13-hunter-trail-scout', 'The hunter in Trail Scout leathers in Mosswatch village'],
  ['14-hunter-shield-block', 'The hunter in Relicforged armour blocking a raptor with a shield in the Verdant Expanse'],
  ['15-iguanodon-herd', 'The hunter in Emberforged armour running past an Iguanodon herd in the Verdant Expanse'],
  ['16-quetzalcoatlus', 'A Quetzalcoatlus gliding over the Celestial Plateau'],
  ['17-catacombs-torchlight', 'The hunter in Boneguard armour holding a bone spear in the torchlit Rootbound Catacombs'],
  ['18-fishing-catch', 'The hunter in Riversteel armour and a fishing cape with a fresh catch in the Drowned Delta'],
  ['19-homestead', 'The hunter in Primal armour in front of the walk-in house on the homestead'],
  ['20-boat', 'The hunter sailing a longboat past an island with a glowing portal']
];
const homeShots = ['01-mossjaw-alpha-fight', '02-triceratops-ride', '03-infernal-allosaurus-ashen', '04-skarn', '05-deepwater-spinosaurus', '17-catacombs-torchlight'];
const galleryOf = list => `<div class="gallery">${list.map(([file, alt]) => `<a href="/media/screenshots/${file}.jpg?v=${shotsVersion}"><img src="/media/screenshots/${file}.jpg?v=${shotsVersion}" alt="${alt}" loading="lazy" width="1920" height="1080"></a>`).join('')}</div>`;
const gallery = galleryOf(homeShots.map(id => shots.find(([file]) => file === id)));
const pressGallery = galleryOf(shots);

const logoLink = (file, label) => `<a href="/media/logo/primalbound-world-${file}.png">${label}</a>`;
const logoCard = (name, label, light = false) => `<figure${light ? ' class="light"' : ''}><img src="/media/logo/primalbound-world-${name}-${light ? 'colour-for-light-backgrounds' : 'colour'}.png" alt="Primalbound World ${label.toLowerCase()}" loading="lazy"><figcaption><strong>${label}</strong><br>${light ? logoLink(name + '-colour-for-light-backgrounds', 'Colour (light backgrounds)') + logoLink(name + '-black', 'Black') : logoLink(name + '-colour', 'Colour') + logoLink(name + '-white', 'White')}</figcaption></figure>`;
const logoGrid = `<div class="logos">${logoCard('stacked', 'Stacked logo')}${logoCard('stacked', 'Stacked logo', true)}${logoCard('horizontal', 'Horizontal logo')}${logoCard('horizontal', 'Horizontal logo', true)}${logoCard('wordmark', 'Wordmark')}${logoCard('wordmark', 'Wordmark', true)}<figure><img src="/media/logo/primalbound-world-emblem-colour.png" alt="Primalbound World emblem" loading="lazy"><figcaption><strong>Emblem</strong><br>${logoLink('emblem-colour', 'Colour')}${logoLink('emblem-white', 'White')}${logoLink('emblem-black', 'Black')}</figcaption></figure></div>`;

const features = `<div class="features">
<article class="card"><span class="number">EXPLORE</span><h3>A living wild</h3><p>Travel from the Mosswatch forest to the catacombs beneath it and on into the Ashen Badlands.</p></article>
<article class="card"><span class="number">FIGHT</span><h3>Sword, shield, companion</h3><p>Block, strike and use special moves with a dinosaur companion fighting at your side.</p></article>
<article class="card"><span class="number">RIDE</span><h3>Tame and ride</h3><p>Raise companions, saddle up and ride into the hunt.</p></article>
<article class="card"><span class="number">GATHER</span><h3>Chop, mine, fish, cook</h3><p>Skills that keep working while you’re away, with your haul waiting when you return.</p></article>
<article class="card"><span class="number">CRAFT</span><h3>Smith, craft, brew</h3><p>Forge fifteen tiers of gear and armour, brew potions and kit out your hunter.</p></article>
<article class="card"><span class="number">CONQUER</span><h3>Bosses and story</h3><p>Clear every chamber, face the guardians and follow the story chapter by chapter.</p></article>
</div>`;

export const primalboundHome = `<section class="hero"><img class="hero-logo" src="/media/logo/hero.png" alt="Primalbound World logo" width="1000" height="673"><div class="eyebrow">PC · In development</div><h1>Ride, fight and build<br>in a wild dinosaur world.</h1><p class="lead">Primalbound World is an adventure about exploring wild lands, raising dinosaur companions and bringing down the beasts that rule them. Now being built in Unreal Engine 5.</p><div class="actions">${steamButton()}${button('#trailer', 'Watch the trailer', true)}${button(game, 'Play on the web', true)}</div>${trailer}</section>
<section class="section"><div class="eyebrow">What you’ll do</div><h2>One hunter. A whole wild world.</h2>${features}</section>
<section class="section"><div class="eyebrow">Screenshots</div><h2>From the current build.</h2>${gallery}<p class="note"><a href="/press/">More media in the press kit →</a></p></section>
<section class="section" id="follow"><div class="eyebrow">Follow development</div><h2>Be there for Early Access.</h2><p>Primalbound World is heading for Early Access. Wishlist it, join the community and get an email when there’s news.</p><div class="actions">${steamButton(true)}${discordButton}${updatesButton}</div></section>
<div class="grid"><article class="card"><span class="number">01 / PC</span><h2>Primalbound World</h2><p>The main game, rebuilt in Unreal Engine 5. A closed playtest is running now. Sign up with your email to get a place.</p><a href="/world/">About the playtest →</a></article><article class="card"><span class="number">02 / BROWSER</span><h2>Primalbound Web</h2><p>The browser RPG with its own cloud account service. Play at primalboundgame.com/web/.</p><p><a href="/web/about/">What is Primalbound Web?</a></p><a href="${game}">Enter Primalbound Web →</a></article></div>
${roadmapSection}
<section class="section"><h2>Find your bearings.</h2><p>Player guides and patch notes for both games are here.</p><div class="actions">${button('/world/wiki/', 'World player guide', true)}${button('/web/wiki/', 'Web player guide', true)}${button('/patch-notes/', 'Patch notes', true)}</div></section>`;

export const primalboundWorld = `<section class="hero"><a class="crumb" href="/">← Primalbound</a><div class="eyebrow">Primalbound World · PC · Closed playtest</div><h1>The closed playtest is underway.</h1><p class="lead">Primalbound World has been rebuilt from the ground up in Unreal Engine 5, with new combat, companions, skills, dungeons and bosses. Players are testing it now. Sign up with your email, then download the playtest app and log in with the same email.</p><div class="actions">${playtestButton}${discordButton}${steamButton(true)}${updatesButton}</div>${trailer}</section>
<section class="section"><div class="eyebrow">Get a place</div><h2>Sign up with your email.</h2><p>Make a free playtest account with your email. There is no password: we email you a 6-digit code each time you log in. Your account page has the download for Windows. Join the Discord to talk with other testers. The <a href="/world/wiki/">World player guide</a> covers what testers need to know.</p><div class="actions">${playtestButton}${discordButton}${updatesButton}</div></section>
<section class="section"><div class="eyebrow">What’s in the new build</div><h2>One hunter. A whole wild world.</h2>${features}<p class="note"><a href="/">Back to the Primalbound homepage →</a></p></section>`;

export const primalboundPress = `<section class="hero"><a class="crumb" href="/">← Primalbound</a><div class="eyebrow">Press kit</div><h1>Primalbound World<br>press kit.</h1><p class="lead">Everything you need to write about Primalbound World. Use any of these assets in coverage of the game.</p><div class="actions">${button('/media/primalbound-world-trailer.mp4', 'Download the trailer (MP4)')}${button('mailto:' + pressContact + '?subject=Primalbound%20press%20enquiry', 'Contact the studio', true)}</div></section>
<section class="section" id="facts"><div class="eyebrow">Fact sheet</div><h2>At a glance.</h2><dl class="facts">
<dt>Game</dt><dd>Primalbound World</dd>
<dt>Developer</dt><dd>Hollow Valley Studios, an independent studio in Queensland, Australia</dd>
<dt>Platform</dt><dd>Windows PC</dd>
<dt>Engine</dt><dd>Unreal Engine 5</dd>
<dt>Status</dt><dd>In development, heading for Early Access</dd>
<dt>Genre</dt><dd>Action adventure with dinosaur companions, gathering and crafting</dd>
<dt>Website</dt><dd><a href="https://primalboundgame.com/">primalboundgame.com</a></dd>
<dt>Press contact</dt><dd><a href="mailto:${pressContact}">${pressContact}</a></dd>
</dl></section>
<section class="section" id="about"><div class="eyebrow">Description</div><h2>About the game.</h2><p><strong>Short:</strong> Ride, fight and build in a wild dinosaur world.</p><p><strong>Long:</strong> Primalbound World is an adventure about exploring wild lands, raising dinosaur companions and bringing down the beasts that rule them. Fight with sword and shield alongside your companion, gather and craft your way through fifteen tiers of gear, delve into catacombs and cross into the Ashen Badlands to face the bosses waiting there.</p>${features}</section>
<section class="section" id="trailer-section"><div class="eyebrow">Trailer</div><h2>Watch and download.</h2>${trailer}<p class="note"><a href="/media/primalbound-world-trailer.mp4?v=20261230">Download the trailer (MP4, 1080p)</a>.</p></section>
<section class="section" id="screenshots"><div class="eyebrow">Screenshots</div><h2>Click for full size.</h2>${pressGallery}</section>
<section class="section" id="logo"><div class="eyebrow">Logo</div><h2>Logos and emblem.</h2><p>Use the colour versions on dark backgrounds and the “for light backgrounds” versions on light ones. Transparent PNGs, 3000 px wide (emblem 2048 px).</p>${logoGrid}<p><a href="/media/logo/primalbound-world-logo.pdf">Download the full logo sheet (PDF)</a></p></section>
<section class="section" id="studio"><div class="eyebrow">Studio</div><h2>Hollow Valley Studios.</h2><p>An independent studio in Queensland, Australia. Everything we make right now goes into Primalbound. <a href="https://hollowvalleystudios.com/">hollowvalleystudios.com</a></p></section>`;
