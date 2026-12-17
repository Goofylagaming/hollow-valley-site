// Public Primalbound World roadmap shown on primalboundgame.com.
// Source: the "Primalbound World: version roadmap" doc. Edit the stages below
// when the plan changes; the feature count and numbering update themselves.
// status: 'planned' | 'working' | 'complete'
export const roadmapStages = [
  { title: 'Dinosaur models', tagline: 'Every dinosaur rebuilt', items: [
    ['0.9.13', 'New dinosaurs, part 1', 'T. rex, raptor, Triceratops, Stegosaurus and a crested plant eater rebuilt with smooth bodies, scaly skin, better eyes and teeth.'],
    ['0.9.14', 'New dinosaurs, part 2', 'Allosaurus, Carnotaurus, Giganotosaurus, Spinosaurus, Ankylosaurus, Pachycephalosaurus, Gallimimus and more, each with its own head, build and markings. New bodies for Pteranodon and Deinosuchus.'],
    ['0.9.15', 'Giants, hybrids and bosses', 'Apatosaurus joins as a long-necked species, plus new bodies for mutants, hybrids and boss dinosaurs, and colour varieties for each land.'],
    ['0.9.16', 'Dinosaurs that move well', 'Walks and runs with weight, tails and necks that follow through, attacks for each family, calls, resting, eating and drinking.']
  ]},
  { title: 'People and weapons', tagline: 'A hunter worth playing', items: [
    ['0.9.17', 'Townspeople who give you work', 'A named person in every land with small jobs that suit the place, short talks and rewards.'],
    ['0.9.18', 'New hunter', 'A new face, hair and body, and armour that changes clearly with each tier.'],
    ['0.9.19', 'Champions and townspeople', 'Emberjaw, Razorcrest, Nightquill and Sunleaf rebuilt at the hunter’s quality, and several kinds of townspeople instead of copies.'],
    ['0.9.20', 'Weapon moves', 'Light, heavy, block, hit and death motions for every weapon, and skills 1 to 4 that each look different.']
  ]},
  { title: 'Fights and loot', tagline: 'Battles with more bite', items: [
    ['0.9.21', 'Bow and magic', 'Skills made for the bow, clearer spells, better arrows and impacts.'],
    ['0.9.22', 'Better bosses', 'More moves per boss, a camera that pillars no longer block, and a better ring of fire in the arena.'],
    ['0.9.23', 'Loot you can recognise', 'Drops that look like the item they are, with a glow for rare finds.']
  ]},
  { title: 'Skilling and homestead', tagline: 'Work that pays off', items: [
    ['0.9.24', 'Every land looks like its work', 'Different trees, ore, plants and fish to see in each land.'],
    ['0.9.25', 'Reasons to level up', 'New tools, recipes and places at set levels, and better rare finds.'],
    ['0.9.26', 'Big town orders', 'Large shared orders that use up full stockpiles, with new homestead buildings as rewards.']
  ]},
  { title: 'Story and world', tagline: 'More to discover', items: [
    ['0.9.27', 'Chapter Three', 'New story in a new land with its own boss.'],
    ['0.9.28', 'Chapter Four', 'The next part of the story, with quests that use your pack and homestead.'],
    ['0.9.29', 'A fuller world', 'Field events, hidden places, weather that matters and more sounds in every land.'],
    ['0.9.30', '10 to 15 hours of goals', 'Chapters, jobs and unlocks tuned into one clear path for new players.']
  ]},
  { title: 'Ready for Steam', tagline: 'The road to early access', items: [
    ['0.10.0', 'Playtest version', 'Steam achievements, cloud saves, the Steam overlay and crash reports, ready for a closed playtest.'],
    ['0.10.1', 'Runs on weaker PCs', 'Tested on weaker PCs and laptops, with faster loading and a smaller download.'],
    ['0.10.2', 'Controller and Steam Deck', 'Full controller play and text sized for small screens.'],
    ['0.10.3', 'What players found', 'Fixes and balance from the playtest.'],
    ['0.11.0', 'Demo', 'The first 10 lands and 500 stages as a free demo for Steam Next Fest.'],
    ['1.0 EA', 'Early access', 'The launch version, with a new trailer, wiki and player guide.']
  ]},
  { title: 'Already in the game', tagline: 'Finished since the move to Unreal Engine 5', status: 'complete', items: [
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
const textList = roadmapStages.filter(s => s.status !== 'complete').map((s, i) => `<li>${pad(i + 1)} ${s.title}: ${s.items.map(([v, n]) => `${n} (${v})`).join(', ')}.</li>`).join('');
const done = roadmapStages.find(s => s.status === 'complete');

export const roadmapSection = `<section class="roadmap" id="roadmap"><h2 class="rm-sr">The road ahead: the future of Primalbound World</h2><a class="rm-pic" href="/media/roadmap/primalbound-world-roadmap.jpg"><img src="/media/roadmap/primalbound-world-roadmap.jpg" width="1080" height="1350" loading="lazy" alt="Primalbound World roadmap: six stages on the road to early access, with ${upcoming} features planned and ${done.items.length} updates already in the game."></a><ol class="rm-sr">${textList}</ol><p class="rm-note">Order and version numbers can change as the game grows.</p></section>`;

export const roadmapStyles = `
.roadmap{max-width:640px;margin:60px auto;text-align:center}
.rm-pic{display:block;border-radius:20px;overflow:hidden;border:1px solid #2f4a3c;box-shadow:0 24px 60px rgba(0,0,0,.45)}.rm-pic img{display:block;width:100%;height:auto}
.rm-pic:focus-visible{outline:3px solid var(--accent);outline-offset:4px}
.roadmap .rm-note{font-size:14px;margin:14px 0 0;color:var(--muted)}
.rm-sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
`;
