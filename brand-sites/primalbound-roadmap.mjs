// Public Primalbound World roadmap shown on primalboundgame.com.
// Source: the "Primalbound World: version roadmap" doc. Edit the stages below
// when the plan changes; the feature count and numbering update themselves.
// status: 'planned' | 'working' | 'complete'
export const roadmapStages = [
  { title: 'The core, reworked', tagline: 'Being designed now', status: 'working', items: [
    ['', 'Idle play you can step into', 'Auto play does the grind, even while the game is closed. Stepping in clears stages faster and pays more.'],
    ['', 'Quests that open the world', 'More than 20 quests, led by main quests such as The Hollow Crown and The Ember Crown. Each land’s guardian is sealed until its quests are done.'],
    ['', 'Combat level and gear levels', 'One combat level shows how strong you are, and gear needs skill levels to wear and make.'],
    ['', '15 gear tiers', 'A new tier every 5 to 10 levels, with more armour sets to work toward.'],
    ['', 'Skill hoods and capes', 'A hood at level 50 and a cape at 99 in every skill, each with stats and a perk of its own.'],
    ['', 'Duel to recruit, saddle to ride', 'Beat an animal in a duel to win it as a companion, then make or buy a saddle to ride it.']
  ]},
  { title: 'Dinosaur models', tagline: 'Every animal rebuilt', items: [
    ['', 'Horned, armoured and long-necked', 'Plant eaters on the Triceratops, Stegosaurus and Parasaurolophus bodies, and the first long-necked giants.'],
    ['', 'Fliers and odd reptiles', 'A new Pteranodon body with flying moves, more pterosaurs, Lystrosaurus, Moschops, Carbonemys and Titanoboa.'],
    ['', 'Hybrids, mutants and bosses', 'New bodies for mutants, hybrids and boss dinosaurs, and colour varieties for each land.'],
    ['', 'Dinosaurs that move well', 'Walks and runs with weight, tails and necks that follow through, calls, resting, eating and drinking.']
  ]},
  { title: 'Hunter, weapons and fights', tagline: 'A hunter worth playing', items: [
    ['', 'Townspeople who give you work', 'A named person in every land with small jobs that suit the place, short talks and rewards.'],
    ['', 'New hunter', 'A new face, hair and body, and armour that changes clearly with each tier.'],
    ['', 'Champions at full quality', 'Emberjaw, Razorcrest, Nightquill and Sunleaf rebuilt at the hunter’s quality.'],
    ['', 'Weapon moves', 'Light, heavy, block, hit and death motions for every weapon.'],
    ['', 'Clearer bows and magic', 'Clearer spells, better arrows and impacts.'],
    ['', 'Better bosses', 'More moves per boss and a camera that pillars no longer block.']
  ]},
  { title: 'Skilling and homestead', tagline: 'Work that pays off', items: [
    ['', 'Every land looks like its work', 'Different plants and fish to see in each land.'],
    ['', 'Reasons to level up', 'New tools, recipes and places at set levels, and better rare finds.'],
    ['', 'Big town orders', 'Large shared orders that use up full stockpiles, with new homestead buildings as rewards.']
  ]},
  { title: 'Story and world', tagline: 'More to discover', items: [
    ['', 'Chapter Three', 'New story in a new land with its own boss.'],
    ['', 'Chapter Four', 'The next part of the story, with quests that use your pack and homestead.'],
    ['', 'A fuller world', 'Field events, hidden places, weather that matters and more sounds in every land.'],
    ['', '10 to 15 hours of goals', 'Chapters, quests and unlocks tuned into one clear path for new players.']
  ]},
  { title: 'Ready for Steam', tagline: 'The road to early access', items: [
    ['', 'Steam playtest', 'Steam achievements, cloud saves, the Steam overlay and crash reports, ready for a closed playtest.'],
    ['', 'Runs on weaker PCs', 'Tested on weaker PCs and laptops, with faster loading and a smaller download.'],
    ['', 'Controller and Steam Deck', 'Full controller play and text sized for small screens.'],
    ['', 'What players found', 'Fixes and balance from the playtest.'],
    ['', 'Demo', 'A free demo for Steam Next Fest.'],
    ['', 'Early access', 'The launch version, with a new trailer, wiki and player guide.']
  ]},
  { title: 'Already in the game', tagline: 'Finished since the move to Unreal Engine 5', status: 'complete', items: [
    ['0.9.15', 'New animals and real riding', '18 new animals including a crocodile family, animals of its own for each land, skills for bows and thrown weapons, and riders who sit properly on all 47 rideable animals.'],
    ['0.9.14', 'Real loot', 'Loot in five grades that lies on the ground as the real item, homesteads that follow their land, and a key to sheathe your weapon.'],
    ['0.9.13', 'New dinosaurs', 'New bodies, skin and moves for 39 of the 40 dinosaurs.'],
    ['0.9.12', 'Family attacks and a busy town', 'An attack for each dinosaur family, and townspeople who work and chat.'],
    ['0.9.11', 'Graphics and help', 'Graphics settings picked to suit your PC, and How to Play pages.'],
    ['0.9.10', 'Story Chapter Two', 'Chapter Two with Cindra, and help for your first half hour.'],
    ['0.9.9', 'Raids and outposts', 'Nest raids, outposts, arena events and doubled storage.'],
    ['0.9.8', 'Perks and town jobs', 'Perks, town jobs, and finds of its own for each land.'],
    ['0.9.7', 'Breeding', 'Breeding, a family tree and heirs.'],
    ['0.9.6', 'Pack roles', 'Species that counter each other, and roles in your pack.'],
    ['0.9.5', 'Pack orders', 'Pack orders and formations.'],
    ['0.9.4', 'Better combat', 'Champion weapons, a dodge roll, better blocking.'],
    ['0.9.3', 'Room to work', 'Skilling areas spread out across each land.'],
    ['0.9.2', 'Gathering and auto-skilling', 'Longer-lasting gathering spots, loot piles and auto-skilling.']
  ]}
];

const pad = n => String(n).padStart(2, '0');
const upcoming = roadmapStages.filter(s => s.status !== 'complete').reduce((n, s) => n + s.items.length, 0);

// The roadmap is shown as one graphic (media/roadmap/primalbound-world-roadmap.jpg,
// 2160x2700, made from roadmapStages). Re-make the graphic when the stages change.
// The same stages are kept as a hidden list for screen readers and search engines.
const textList = roadmapStages.filter(s => s.status !== 'complete').map((s, i) => `<li>${pad(i + 1)} ${s.title}: ${s.items.map(([v, n]) => v ? `${n} (${v})` : n).join(', ')}.</li>`).join('');
const done = roadmapStages.find(s => s.status === 'complete');

export const roadmapSection = `<section class="roadmap" id="roadmap"><h2 class="rm-sr">The road ahead: the future of Primalbound World</h2><a class="rm-pic" href="/media/roadmap/primalbound-world-roadmap.jpg?v=20261218"><img src="/media/roadmap/primalbound-world-roadmap.jpg?v=20261218" width="1080" height="1350" loading="lazy" alt="Primalbound World roadmap: the core of the game being reworked, then five more stages on the road to early access, with ${upcoming} features planned and ${done.items.length} updates already in the game."></a><ol class="rm-sr">${textList}</ol></section>`;

export const roadmapStyles = `
.roadmap{max-width:640px;margin:60px auto;text-align:center}
.rm-pic{display:block;border-radius:20px;overflow:hidden;border:1px solid #2f4a3c;box-shadow:0 24px 60px rgba(0,0,0,.45)}.rm-pic img{display:block;width:100%;height:auto}
.rm-pic:focus-visible{outline:3px solid var(--accent);outline-offset:4px}
.rm-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
`;
