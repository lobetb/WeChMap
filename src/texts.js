// Static texts: safety advice and a short, cautious summary of picking rules per region.
// Rules change and differ per site — the app always tells users to check local signage.

export const SAFETY = `
<ul>
  <li><b>Never eat a mushroom unless you are 100 % sure of its identity.</b> This app predicts
  where species are <i>likely</i> to grow; it does not identify mushrooms. Several deadly species
  (Amanita phalloides, small Lepiota, Gyromitra, Cortinarius) grow in the same woods.</li>
  <li>When in doubt, ask an expert: local mycological societies (in Flanders the KVMV and its local
  circles, in Wallonia the regional "cercles de mycologie") organise identification sessions in autumn. Pharmacists are no longer a reliable check.</li>
  <li>In case of suspected poisoning call the Belgian <b>Poison Centre: 070 245 245</b> (24/7),
  or 112 in an emergency. Keep a sample of what was eaten.</li>
  <li>Cook all wild mushrooms thoroughly. Eat moderate amounts, and only fresh, firm specimens.</li>
  <li>Avoid road verges, industrial sites and fields that may be sprayed.</li>
  <li>Pick responsibly: cut or twist gently, leave small and old specimens, never rake the litter,
  take only what you will eat, and stay on paths where required.</li>
</ul>`;

export const REGION_RULES = {
  1: {
    name: 'Flanders',
    text: `In Flanders, picking mushrooms in forests and nature areas generally requires the permission of the
    owner or manager (Forest Decree / Nature Decree), and is forbidden in nature reserves. Some public forests
    managed by the Agentschap voor Natuur en Bos tolerate small quantities for personal use along open paths —
    check the signs at the entrance or the managing body (ANB, Natuurpunt, municipality).`,
  },
  2: {
    name: 'Wallonia',
    text: `In Wallonia, the Forest Code allows managers to regulate picking. In many public forests picking a small
    quantity for personal consumption is tolerated where it is not forbidden, but rules vary by commune and
    cantonment of the DNF (Département de la Nature et des Forêts), and picking is forbidden in nature reserves
    and on private land without permission. Respect hunting closures in autumn (road signs "chasse").`,
  },
  3: {
    name: 'Brussels',
    text: `In the Brussels-Capital Region (including the Brussels part of the Sonian Forest) picking mushrooms is
    generally not allowed in forests and nature reserves. Check the rules of Brussels Environment before picking
    in parks.`,
  },
};
