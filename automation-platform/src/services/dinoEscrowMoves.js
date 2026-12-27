// Moving a held dinosaur out of the marketplace escrow folder, shared by dino
// gifts and dino swaps. Both calls are safe to repeat after a lost answer.
const files = require('./parkedDinoFileService');

const slotFor = (prefix, escrowId) => `${prefix}_${escrowId.replace(/-/g, '').slice(0, 24)}`;

// The game writes the new copy before it removes the escrow copy, so a missing
// escrow copy means an earlier attempt already finished.
async function moveOut(escrowId, move) {
  try {
    await move();
  } catch (error) {
    if (Number.isInteger(error.status) || await files.escrowExists(escrowId)) throw error;
  }
}

function deliver({ escrowId, steamId, prefix }) {
  return moveOut(escrowId, () => files.transferEscrowToStored({ listingId: escrowId, buyerSteamId: steamId, buyerSlot: slotFor(prefix, escrowId) }));
}

async function giveBack({ escrowId, ownerSteamId, originalSlot, prefix }) {
  try {
    await moveOut(escrowId, () => files.restoreEscrowToSeller({ listingId: escrowId, sellerSteamId: ownerSteamId, sellerSlot: originalSlot }));
  } catch (error) {
    if (error.code !== 'DINO_TARGET_EXISTS') throw error;
    // The owner has since parked another dinosaur in that slot.
    await deliver({ escrowId, steamId: ownerSteamId, prefix });
  }
}

module.exports = { deliver, giveBack };
