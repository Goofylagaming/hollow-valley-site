// Public Primalbound World roadmap shown on primalboundgame.com.
// Source: the "Primalbound World: version roadmap" doc. Edit the stages below
// when the plan changes; the feature count and numbering update themselves.
// status: 'planned' | 'working' | 'complete'
// Each item is [version, name, description, state]. state: 'live' = testers have it,
// 'built' = finished and coming in the next update, 'building' = being made now,
// left out = planned.
export const roadmapStages = [
  { title: 'Dinosaur models', tagline: 'Every animal rebuilt', items: [
    ['', 'Horned, armoured and long-necked', 'Plant eaters on the Triceratops, Stegosaurus and Parasaurolophus bodies, and the first long-necked giants.', 'live'],
    ['', 'Fliers and odd reptiles', 'A new Pteranodon body with flying moves, more pterosaurs, Lystrosaurus, Moschops, Carbonemys and Titanoboa.', 'live'],
    ['', 'Hybrids, mutants and bosses', 'New bodies for mutants, hybrids and boss dinosaurs, and colour varieties for each land.', 'live'],
    ['', 'Dinosaurs that move well', 'Walks and runs with weight, tails and necks that follow through, resting, eating and drinking.', 'live']
  ]},
  { title: 'Hunter, weapons and fights', tagline: 'A hunter worth playing', items: [
    ['', 'Townspeople who give you work', 'A named person in every land with small jobs that suit the place, short talks and rewards.', 'live'],
    ['', 'New hunter', 'A new face, hair and body.', 'live'],
    ['', 'Champions at full quality', 'Emberjaw, Razorcrest, Nightquill and Sunleaf rebuilt at the hunter’s quality.', 'live'],
    ['', 'Weapon moves', 'Light, heavy, block, hit and death motions for every weapon.', 'live'],
    ['', 'Clearer bows and magic', 'Every spell school has its own bolt and hit, area spells show where they will land, and arrows and thrown weapons leave a clearer streak.', 'live'],
    ['', 'Hide, horn and bone gear', 'Weapons and armour made from dinosaur hide, horn and bone that change clearly with each tier.', 'building'],
    ['', 'Better bosses', 'More moves per boss and a camera that pillars no longer block.', 'live']
  ]},
  { title: 'Skilling and homestead', tagline: 'Work that pays off', items: [
    ['', 'Every land looks like its work', 'Different plants and fish to see in each land.', 'live'],
    ['', 'Reasons to level up', 'New tools, recipes and places at set levels, and better rare finds.', 'live'],
    ['', 'Auto-quest', 'Pick a quest and your hunter does the legwork: walking, gathering, crafting and hunting. The story and the big fights stay in your hands.', 'live'],
    ['', 'Big town orders', 'Large shared orders that use up full stockpiles, with new homestead buildings as rewards.', 'live']
  ]},
  { title: 'Story and world', tagline: 'More to discover', items: [
    ['', 'Chapter Four', 'The next part of the story, with quests that use your pack and homestead.'],
    ['', 'A fuller world', 'Field events, hidden places, weather that matters and more sounds in every land.', 'live'],
    ['', '10 to 15 hours of goals', 'Chapters, quests and unlocks tuned into one clear path for new players.', 'live'],
    ['', 'Auto-dungeon and dungeon quests', 'Beat a dungeon’s guardian once yourself, then let your hunter clear it again. Nine new quests take you into the dungeons.', 'live']
  ]},
  { title: 'Islands and major bosses', tagline: 'Build a boat and sail on', status: 'working', items: [
    ['', 'Build your own boat', 'Gather for it, hammer it together part by part, name it and launch it.', 'live'],
    ['', 'Sail to new islands', 'One island for each world tier, from The First Shore on, reached by boat instead of through a gate.', 'live'],
    ['', 'The first major boss', 'A big fight at stage 1,000, with a quest that prepares you for it.', 'live'],
    ['', 'A look of its own for each island', 'Its own sky, light, sea and landing place.'],
    ['', 'A major boss on every island', 'Each with an idea of its own to work out.'],
    ['', 'The end-game boss', 'The hardest fight in the game, for hunters who have beaten all the others.']
  ]},
  { title: 'Ready for Steam', tagline: 'The road to early access', items: [
    ['', 'Steam playtest', 'Steam achievements, cloud saves, the Steam overlay and crash reports, ready for a closed playtest.'],
    ['', 'Runs on weaker PCs', 'Tested on weaker PCs and laptops, with faster loading and a smaller download.', 'live'],
    ['', 'Controller and Steam Deck', 'Full controller play and text sized for small screens.', 'live'],
    ['', 'What players found', 'Fixes and balance from the playtest.'],
    ['', 'Demo', 'A free demo for Steam Next Fest.'],
    ['', 'Early access', 'The launch version, with a new trailer, wiki and player guide.']
  ]},
  { title: 'Already in the game', tagline: 'Finished since the move to Unreal Engine 5', status: 'complete', items: [
    ['0.11.17', 'Bone weapons and cloth capes', 'Battleaxes, greatswords, spears and glaives made of bone and horn, skill capes and hoods of real cloth, and big hunters that step as they turn and bite.'],
    ['0.11.17', 'Clearer magic and a homestead to use', 'Every spell school has its own bolt and hit, arrows leave a clearer streak, homestead buildings can be used, and your hunter has a house to walk into.'],
    ['0.11.17', 'Boats, islands and the first major boss', 'Build a boat and sail to a new island for each tier, fight Orrath at stage 1,000, let auto-dungeon clear dungeons you have beaten, and play with a controller or on weaker PCs.'],
    ['0.11.17', 'The biggest update so far', 'Mutants, hybrids and rebuilt champions, new combat moves, auto-quest, townspeople with jobs, 31 side quests, big town orders, weather and hidden places.'],
    ['0.11.16', 'The guardians rebuilt', 'Ten of the big dinosaurs have new, detailed bodies, and Skarn and Cindra have crowns of their own.'],
    ['0.11.15', 'Block, bow and staff', 'Your hunter turns to face attackers while blocking, and draws bows and casts from a proper stance.'],
    ['0.11.13', 'The Trail Warden', 'A new face, hair and body for your hunter, with new leather armour.'],
    ['0.11.12', 'Steadier on their feet', 'Feet that follow the slope, and tails and necks that swing through a turn.'],
    ['0.11.11', 'Wings overhead', 'Five fliers and four odd reptiles, each in its own land.'],
    ['0.11.9', 'Eleven new herds', 'Horned, armoured and duck-billed herds that graze and defend themselves.'],
    ['0.11.8', 'The first giants', 'Six long-necked giants, up to 35 m long.'],
    ['0.11.7', 'Maren’s walkthrough', 'A guided first ten minutes that you can skip.'],
    ['0.11.5', 'Six menu hubs', 'The menus merged into six hubs, with help on every tab.'],
    ['0.11.2', 'Save backups and controllers', 'Rolling save backups, crash reports, and better controller and Steam Deck play.'],
    ['0.11.0', 'The Drowned Delta', 'A third land with its own main quest, eight side quests, World Tasks and Story Chapter Three.'],
    ['0.10.0', 'The core, reworked', 'Quests that open the world, a combat level, 15 gear tiers, skill hoods and capes, duels to win companions, saddles to ride them, and making skills that keep working while the game is closed.'],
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
const ahead = roadmapStages.filter(s => s.status !== 'complete');
export const isFinished = s => s.items.every(i => i[3] === 'live');
const finished = ahead.filter(isFinished).length;
const stateText = { live: 'in the game', built: 'built, coming in the next update', building: 'being built now' };
const countState = test => ahead.reduce((n, s) => n + s.items.filter(i => test(i[3])).length, 0);
export const roadmapCounts = { live: countState(x => x === 'live'), built: countState(x => x === 'built'), toCome: countState(x => !x || x === 'building') };

// The roadmap is shown as one graphic (media/roadmap/primalbound-world-roadmap.jpg,
// 2160x2700, made from roadmapStages). Re-make the graphic when the stages change.
// The same stages are kept as a hidden list for screen readers and search engines.
const textList = ahead.map((s, i) => `<li>${pad(i + 1)} ${s.title}: ${s.items.map(([, n, , state]) => state ? `${n} (${stateText[state]})` : n).join(', ')}.</li>`).join('');
const done = roadmapStages.find(s => s.status === 'complete');

export const roadmapSection = `<section class="roadmap" id="roadmap"><h2 class="rm-sr">The road ahead: the future of Primalbound World</h2><a class="rm-pic" href="/media/roadmap/primalbound-world-roadmap.jpg?v=20261230"><img src="/media/roadmap/primalbound-world-roadmap.jpg?v=20261230" width="1080" height="1350" loading="lazy" alt="Primalbound World roadmap: ${finished} of ${ahead.length} stages are finished, and more islands and major bosses are being made now on the road to early access. ${done.items.length} updates are already in the game${roadmapCounts.built ? `, ${roadmapCounts.built} ${roadmapCounts.built === 1 ? 'feature is' : 'features are'} built for the next update and ${roadmapCounts.toCome} are still to come.` : ` and ${roadmapCounts.toCome} features are still to come.`}"></a><ol class="rm-sr">${textList}</ol></section>`;

export const roadmapStyles = `
.roadmap{max-width:640px;margin:60px auto;text-align:center}
.rm-pic{display:block;border-radius:20px;overflow:hidden;border:1px solid #2f4a3c;box-shadow:0 24px 60px rgba(0,0,0,.45)}.rm-pic img{display:block;width:100%;height:auto}
.rm-pic:focus-visible{outline:3px solid var(--accent);outline-offset:4px}
.rm-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
`;
