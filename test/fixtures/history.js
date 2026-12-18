/**
 * Labelled evaluation set for the retrieval engine: nonconformances from four different
 * plants, written the way different people write tickets (synonyms, word order, noise).
 * `group` is the ground truth: tickets with the same group describe the same failure mode
 * of the same thing and should find each other; everything else should not.
 * None of these words are known to the engine in advance.
 */
export const HISTORY = [
  // Medical device molding
  { key: 'MD-1', group: 'housing-crack', summary: 'Hairline cracks on catheter housing near gate, Line 3', description: '14 of 500 housings cracked near the gate at final visual inspection.', rootCause: 'Mold temperature 54 C after chiller maintenance, below 60-65 C spec.' },
  { key: 'MD-2', group: 'housing-crack', summary: 'Cracked catheter housings at luer thread root', description: '9 cracked housings found in AQL sample; cracks start at the luer thread root.', rootCause: 'Resin moisture 0.04%, dryer timer reset after power outage.' },
  { key: 'MD-3', group: 'housing-crack', summary: 'Micro-cracks and stress whitening at luer thread of housing', description: 'Stress whitening on several catheter housings; 3 parts with micro-cracks under magnification.', rootCause: '' },
  { key: 'MD-4', group: 'connector-shortshot', summary: 'Short shot on IV connector tip', description: 'Incomplete fill on connector tip detected by vision system, 2.1% rejects.', rootCause: 'Worn check ring in injection unit.' },
  { key: 'MD-5', group: 'connector-shortshot', summary: 'IV connector incomplete fill at tip, vision rejects rising', description: 'Vision system rejects for incomplete fill at the tip climbed to 3%.', rootCause: '' },
  { key: 'MD-6', group: 'pouch-label', summary: 'Wrong lot number printed on catheter pouch labels', description: 'Pouch labels printed with previous lot number; caught before shipment.', rootCause: 'Wrong label template selected, no second-person check.' },
  { key: 'MD-7', group: 'pouch-label', summary: 'Pouch label shows previous lot code', description: 'Label printer kept previous lot code on catheter pouches after changeover.', rootCause: '' },
  { key: 'MD-8', group: 'cleanroom-particles', summary: 'Particles on IV connectors, cleanroom count above ISO 7', description: 'Visible particulate on 6 connectors; particle count over limit for 2 hours.', rootCause: 'HEPA differential pressure alarm muted during maintenance.' },
  { key: 'MD-9', group: 'cleanroom-particles', summary: 'Particulate contamination found on connectors after HEPA maintenance', description: 'Foreign particles on connectors; cleanroom particle counter exceeded ISO class 7.', rootCause: '' },

  // Automotive stamping and assembly
  { key: 'AU-1', group: 'bracket-burr', summary: 'Sharp burrs on stamped seat bracket edges', description: 'Burrs up to 0.4 mm along trimmed edge of seat bracket, customer complaint.', rootCause: 'Trim die worn, regrind interval exceeded.' },
  { key: 'AU-2', group: 'bracket-burr', summary: 'Seat bracket trimmed edge burr out of spec', description: 'Burr height above 0.2 mm limit on trimmed edge, press 12.', rootCause: '' },
  { key: 'AU-3', group: 'weld-porosity', summary: 'Porosity in MIG weld seam on exhaust flange', description: 'X-ray shows porosity in weld seam of exhaust flange, 4% of parts.', rootCause: 'Shielding gas flow dropped, leaking hose.' },
  { key: 'AU-4', group: 'weld-porosity', summary: 'Weld seam porosity on exhaust flanges, robot cell 4', description: 'Pores found in weld seams of flanges during destructive test.', rootCause: '' },
  { key: 'AU-5', group: 'torque', summary: 'Wheel nut torque below specification at final assembly', description: 'Audit found wheel nuts at 95 Nm, spec 120 Nm, station 7.', rootCause: 'Nutrunner calibration expired.' },
  { key: 'AU-6', group: 'torque', summary: 'Under-torqued wheel nuts found in audit', description: 'Wheel nut torque measured low on 3 vehicles; nutrunner suspected.', rootCause: '' },
  { key: 'AU-7', group: 'paint-crater', summary: 'Paint craters on door panels after topcoat', description: 'Silicone-type craters in topcoat on door panels, paint shop line 2.', rootCause: 'Silicone contamination from new hand cream in paint shop.' },
  { key: 'AU-8', group: 'paint-crater', summary: 'Craters in topcoat of door panel', description: 'Fish-eye craters in the topcoat on several door panels.', rootCause: '' },

  // Electronics PCB assembly
  { key: 'EL-1', group: 'solder-bridge', summary: 'Solder bridges on QFN controller pins', description: 'AOI flagged solder bridges between QFN pins on controller board, 2.5% fallout.', rootCause: 'Stencil aperture too large after stencil change.' },
  { key: 'EL-2', group: 'solder-bridge', summary: 'Shorts between QFN pins found by AOI', description: 'Solder bridging on QFN package pins causes shorts at ICT.', rootCause: '' },
  { key: 'EL-3', group: 'tombstone', summary: 'Tombstoning of 0402 capacitors after reflow', description: '0402 capacitors standing on one end after reflow oven.', rootCause: 'Uneven pad heating, reflow profile changed.' },
  { key: 'EL-4', group: 'tombstone', summary: '0402 capacitor tombstone defects rising', description: 'Tombstoned 0402 parts at AOI after reflow profile update.', rootCause: '' },
  { key: 'EL-5', group: 'esd', summary: 'ESD damage suspected on sensor modules', description: 'Sensor modules fail functional test; failure analysis shows ESD damage at input pins.', rootCause: 'Ionizer at rework station not working.' },
  { key: 'EL-6', group: 'esd', summary: 'Sensor module input pins damaged by electrostatic discharge', description: 'Functional test failures traced to electrostatic discharge at sensor inputs.', rootCause: '' },

  // Food packaging
  { key: 'FD-1', group: 'seal-leak', summary: 'Leaking seals on yogurt cup lids', description: 'Lid seal leaks found in vacuum leak test, filler 2, 1.2% of cups.', rootCause: 'Sealing head temperature below setpoint, faulty thermocouple.' },
  { key: 'FD-2', group: 'seal-leak', summary: 'Yogurt cups fail vacuum leak test at lid seal', description: 'Weak lid seals on cups from filler 2, product leaking in cases.', rootCause: '' },
  { key: 'FD-3', group: 'metal', summary: 'Metal detector reject: wire fragment in granola bars', description: 'Metal detector rejected bars; stainless wire fragment found.', rootCause: 'Broken mixer whisk wire.' },
  { key: 'FD-4', group: 'metal', summary: 'Stainless wire fragment found in granola bar', description: 'Foreign body complaint: small stainless steel wire in a granola bar.', rootCause: '' },
  { key: 'FD-5', group: 'allergen-label', summary: 'Undeclared sesame on cracker label', description: 'Cracker packs labelled without sesame allergen after recipe change.', rootCause: 'Label artwork not updated after recipe change.' },
  { key: 'FD-6', group: 'allergen-label', summary: 'Sesame allergen missing from cracker packaging label', description: 'Allergen declaration missing sesame on cracker packs.', rootCause: '' },

  // Hard negatives: same product or same station, different failure mode.
  { key: 'MD-10', group: 'barrel-crack', summary: 'Cracked syringe barrel flange after assembly', description: 'Flange cracks on syringe barrels found after plunger assembly.', rootCause: '' },
  { key: 'MD-11', group: 'housing-color', summary: 'Yellow discoloration on catheter housing, Line 3', description: 'Catheter housings from Line 3 slightly yellow at startup.', rootCause: 'Regrind ratio above 25%.' },
  { key: 'AU-9', group: 'bracket-crack', summary: 'Crack in stamped seat bracket at bend radius', description: 'Seat brackets cracking at the bend radius, press 12, material lot suspected.', rootCause: '' },
  { key: 'EL-7', group: 'qfn-void', summary: 'Voids under QFN thermal pad in X-ray', description: 'X-ray shows 40% voiding under the QFN thermal pad of the controller board.', rootCause: '' },
  { key: 'FD-7', group: 'cup-dent', summary: 'Dented yogurt cups from filler 2', description: 'Cups dented at the rim by the filler 2 transfer star wheel.', rootCause: '' },
];

/**
 * What the extraction step is expected to return for each group (failure mode + component).
 * Used to test the second stage (failure-mode verification) without calling an LLM.
 */
export const EXTRACTED = {
  'housing-crack': { failureMode: 'crack', component: 'catheter housing' },
  'connector-shortshot': { failureMode: 'short shot', component: 'iv connector' },
  'pouch-label': { failureMode: 'wrong lot number on label', component: 'catheter pouch label' },
  'cleanroom-particles': { failureMode: 'particulate contamination', component: 'iv connector' },
  'bracket-burr': { failureMode: 'burr', component: 'seat bracket' },
  'weld-porosity': { failureMode: 'weld porosity', component: 'exhaust flange' },
  torque: { failureMode: 'under-torque', component: 'wheel nut' },
  'paint-crater': { failureMode: 'paint crater', component: 'door panel' },
  'solder-bridge': { failureMode: 'solder bridge', component: 'qfn controller' },
  tombstone: { failureMode: 'tombstoning', component: '0402 capacitor' },
  esd: { failureMode: 'esd damage', component: 'sensor module' },
  'seal-leak': { failureMode: 'seal leak', component: 'yogurt cup lid' },
  metal: { failureMode: 'metal foreign body', component: 'granola bar' },
  'allergen-label': { failureMode: 'undeclared allergen', component: 'cracker label' },
  'barrel-crack': { failureMode: 'crack', component: 'syringe barrel' },
  'housing-color': { failureMode: 'discoloration', component: 'catheter housing' },
  'bracket-crack': { failureMode: 'crack', component: 'seat bracket' },
  'qfn-void': { failureMode: 'solder void', component: 'qfn controller' },
  'cup-dent': { failureMode: 'dent', component: 'yogurt cup' },
};
