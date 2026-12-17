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
    ['1.0 EA', 'Early access', 'The launch version, with a new trailer, wiki and player guide. Planned for July 2027.']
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

const stage = (s, i) => `<details class="rm-stage${s.status === 'complete' ? ' rm-done' : ''}"><summary><span class="rm-num">${pad(i + 1)}</span><span class="rm-head"><strong>${s.title}</strong><small>${s.tagline} · ${s.items.length} ${s.status === 'complete' ? 'updates' : 'features'}</small></span><span class="rm-plus" aria-hidden="true"></span></summary><ol class="rm-items">${s.items.map(([v, name, text]) => `<li><span class="rm-ver">${v}</span><div><strong>${name}</strong>${s.status === 'complete' ? ' <span class="rm-tag">Complete</span>' : ''}<p>${text}</p></div></li>`).join('')}</ol></details>`;

export const roadmapSection = `<section class="roadmap" id="roadmap"><div class="rm-top"><div><div class="eyebrow">The road ahead</div><h2>The future of<br><em>Primalbound World.</em></h2></div><div class="rm-count"><b>${upcoming}</b><span>features planned</span></div></div><p class="rm-lead">Explore what’s coming. Open a stage to see each update.</p><p class="rm-note">Version numbers and order can change as the game grows. Complete means it’s already in the game.</p><div class="rm-grid">${roadmapStages.map(stage).join('')}</div></section>`;

export const roadmapStyles = `
.roadmap{margin:60px 0;padding:44px 42px;border:1px solid #2f4a3c;border-radius:22px;background:linear-gradient(160deg,#16291f,#0f1d17 60%,#12221b)}
.rm-top{display:flex;justify-content:space-between;align-items:flex-start;gap:24px}.roadmap .eyebrow{color:#d9bf7a;font-weight:700}.roadmap h2{font-variant:small-caps;font-size:clamp(34px,4.4vw,52px);line-height:1.05;margin:16px 0 0;font-weight:700}.roadmap h2 em{font-style:normal;color:#7fd99b}
.rm-count{text-align:center;padding-top:10px}.rm-count b{display:block;font:400 48px/1 Georgia,serif;color:#e6c97f}.rm-count span{font-size:13px;letter-spacing:.14em;text-transform:uppercase;color:#e6c97f}
.rm-lead{margin:26px 0 4px;color:var(--ink)}.rm-note{font-size:14px;margin:0 0 26px}
.rm-grid{display:grid;grid-template-columns:1fr 1fr;gap:0 26px;align-items:start}
.rm-stage{border-top:1px solid #2f4a3c}.rm-stage summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:16px;padding:20px 0}.rm-stage summary::-webkit-details-marker{display:none}
.rm-num{flex:0 0 38px;height:38px;border:1px solid #4a6b55;border-radius:50%;display:grid;place-items:center;font-size:15px;color:#e6c97f}
.rm-head{flex:1;min-width:0}.rm-head strong{display:block;font-size:17px}.rm-head small{display:block;font-size:14px;color:var(--muted)}
.rm-plus:before{content:'+';font-size:24px;color:#7fd99b}.rm-stage[open] .rm-plus:before{content:'−'}
.rm-stage summary:hover strong{color:#7fd99b}.rm-stage summary:focus-visible{outline:3px solid var(--accent);outline-offset:4px}
.rm-items{list-style:none;margin:0 0 20px;padding:0 0 0 54px;display:grid;gap:14px}.rm-items li{display:flex;gap:14px}.rm-items strong{font-size:15px}.rm-items p{margin:2px 0 0;font-size:14px;line-height:1.55}
.rm-ver{flex:0 0 62px;font-size:12px;letter-spacing:.06em;color:#e6c97f;padding-top:3px}
.rm-tag{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#7fd99b;border:1px solid #3e6a4d;border-radius:20px;padding:1px 8px;margin-left:4px}
.rm-done .rm-num{border-color:#7fd99b;color:#7fd99b}
@media(max-width:800px){.roadmap{padding:30px 22px;border-radius:16px}.rm-grid{grid-template-columns:1fr}.rm-top{flex-direction:column}.rm-items{padding-left:0}.rm-count{text-align:left}}
`;
