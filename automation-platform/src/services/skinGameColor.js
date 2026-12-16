// The game does not apply a zone whose colour is exactly black (0,0,0): the
// skin comes out wrong, while #010101 works. Send pure black to the game as
// #010101 (1/255 per channel), which looks the same. The saved preset keeps
// #000000, so the website still shows and exports pure black.
const GAME_NEAR_BLACK = 1 / 255;

function gameColorValue(color) {
  const rgb = ['r', 'g', 'b'].map((channel) => Number(color[channel]));
  const black = rgb.every((value) => value === 0);
  return [...rgb.map((value) => (black ? GAME_NEAR_BLACK : value)), Number(color.a)]
    .map((value) => value.toFixed(6))
    .join(',');
}

module.exports = { GAME_NEAR_BLACK, gameColorValue };
