// primalboundgame.com search setup: page heads, structured data, robots.txt,
// sitemap.xml, llms.txt and the /web/about/ page.
//
// /web/ itself is served by the game through the primalboundgame.com/web/
// gateway, so its title, description and structured data live in the game's
// own index.html, not here.

const site = 'https://primalboundgame.com';

// The /web/* gateway sends every path to the game except /web/wiki/. Until
// /web/about/ is exempted the same way, the live address shows the game, so
// the page stays out of the sitemap. Set this to true once the live address
// returns the about page.
export const webAboutRouted = false;

const meta = (title, description, path) =>
  `<link rel="canonical" href="${site}${path}"><meta property="og:title" content="${title}"><meta property="og:description" content="${description}"><meta property="og:url" content="${site}${path}">`;

const ld = data => `<script type="application/ld+json">${JSON.stringify(data, null, 2)}</script>`;

const studio = { '@type': 'Organization', name: 'Hollow Valley Studios', url: 'https://hollowvalleystudios.com/' };

export const homeSeo = {
  title: 'Primalbound World | Dinosaur adventure game for PC',
  description: 'Tame and ride dinosaurs, fight huge beasts and craft your gear in Primalbound World, a PC adventure game now in development in Unreal Engine 5.'
};
homeSeo.head = meta(homeSeo.title, homeSeo.description, '/') +
  '<meta property="og:type" content="website"><meta property="og:site_name" content="Primalbound"><meta property="og:image" content="https://primalboundgame.com/media/trailer-poster.jpg"><meta name="twitter:card" content="summary_large_image">' +
  ld({
    '@context': 'https://schema.org',
    '@type': 'VideoGame',
    name: 'Primalbound World',
    url: site + '/',
    description: 'An action adventure game for Windows PC about exploring wild lands, raising dinosaur companions and bringing down the beasts that rule them. In development in Unreal Engine 5.',
    image: site + '/media/trailer-poster.jpg',
    genre: ['Action adventure'],
    gamePlatform: 'Windows PC',
    operatingSystem: 'Windows',
    applicationCategory: 'Game',
    author: studio
  });

export const worldSeo = {
  title: 'Primalbound World playtest | PC dinosaur game',
  description: 'Primalbound World is in a small closed playtest. Ask for a place on Discord and follow the dinosaur action adventure for Windows PC.'
};
worldSeo.head = meta(worldSeo.title, worldSeo.description, '/world/');

export const webAboutSeo = {
  title: 'What is Primalbound Web? | Browser dinosaur RPG',
  description: 'Primalbound Web is a dinosaur idle RPG you play in your browser. See how packs, breeding, gear and shared dungeons work, then start as a guest.'
};
webAboutSeo.head = meta(webAboutSeo.title, webAboutSeo.description, '/web/about/');

// Structured data for /web/, to go into the game's index.html (see the note at the top).
export const webGameLd = ld({
  '@context': 'https://schema.org',
  '@type': 'VideoGame',
  name: 'Primalbound Web',
  url: site + '/web/',
  description: 'A dinosaur idle RPG played in the browser, with 20 biomes, 10,000 encounters and 172 species.',
  genre: ['Idle RPG'],
  gamePlatform: 'Web browser',
  applicationCategory: 'Game',
  author: studio
});

export const webAbout = `<section class="hero"><a class="crumb" href="/">← Primalbound</a><div class="eyebrow">Primalbound Web · Browser game</div><h1>Primalbound Web: a dinosaur idle RPG in your browser</h1><p class="lead">Primalbound Web is a dinosaur idle RPG you play in your browser, with no download. You lead a pack of three dinosaurs through 20 biomes and 10,000 encounters, and collect from 172 species.</p><div class="actions"><a class="button" href="/web/">Play Primalbound Web</a></div></section>
<section class="section"><h2>What do you do in the game?</h2><p>Send your pack on expeditions, gather supplies at your Outpost and recruit new dinosaurs to your Sanctuary. Along the way you breed companions, unlock mutations, craft gear and face guardians.</p></section>
<section class="section"><h2>Do I need an account?</h2><p>No. You can start as a guest, and your progress is saved on that device. Sign in to use a cloud account.</p></section>
<section class="section"><h2>Can I play with other people?</h2><p>Yes. Signed-in players can join a clan, take on shared dungeons and build up a Clan Lodge.</p></section>
<section class="section"><h2>Is this the same game as Primalbound World?</h2><p>No. <a href="/world/">Primalbound World</a> is a separate adventure game for Windows PC. Saves do not move between the two.</p></section>
<section class="section"><p>New here? Read the <a href="/web/wiki/">player guide</a>.</p></section>`;

export const robotsProduction = `User-agent: *
Allow: /

Sitemap: https://primalboundgame.com/sitemap.xml
`;

export const sitemapPaths = ['/', '/world/', '/world/wiki/', '/world/patch-notes/', '/web/', '/web/about/', '/web/wiki/', '/patch-notes/', '/patch-notes/web/', '/press/']
  .filter(path => path !== '/web/about/' || webAboutRouted);

export const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapPaths.map(path => `  <url><loc>${site}${path}</loc></url>`).join('\n')}
</urlset>
`;

export const llms = `# Primalbound

> Two dinosaur games by Hollow Valley Studios, an independent studio in
> Queensland, Australia: Primalbound World for PC and Primalbound Web for browsers.

## Primalbound World
- Action adventure for Windows PC, built in Unreal Engine 5
- Status: in development, heading for Early Access. Small closed playtest, limited places via Discord
- Tame and ride dinosaurs, sword and shield combat, gathering, crafting, bosses
- Details: https://primalboundgame.com/world/
- Player guide: https://primalboundgame.com/world/wiki/

## Primalbound Web
- Dinosaur idle RPG played in the browser, no download
- 20 biomes, 10,000 encounters, 172 species
- Guest play available. Saves are separate from Primalbound World
- Play: https://primalboundgame.com/web/
- Player guide: https://primalboundgame.com/web/wiki/

## More
- Patch notes: https://primalboundgame.com/patch-notes/
- Press kit: https://primalboundgame.com/press/
- Contact: support@primalboundgame.com
`;
