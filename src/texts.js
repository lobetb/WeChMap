// Static texts: safety advice and a short, cautious summary of picking rules per region, per language.
// Rules change and differ per site — the app always tells users to check local signage.
import { LANG } from './i18n.js';

const SAFETY_ALL = {
  en: `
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
</ul>`,
  fr: `
<ul>
  <li><b>Ne mangez jamais un champignon sans être sûr à 100 % de son identité.</b> Cette application prédit
  où les espèces ont <i>des chances</i> de pousser ; elle n’identifie pas les champignons. Plusieurs espèces
  mortelles (amanite phalloïde, petites lépiotes, gyromitre, cortinaires) poussent dans les mêmes bois.</li>
  <li>En cas de doute, demandez à un expert : les cercles de mycologie locaux (en Wallonie et à Bruxelles,
  et la KVMV et ses cercles en Flandre) organisent des séances de détermination en automne. Les pharmaciens
  ne sont plus une vérification fiable.</li>
  <li>En cas de suspicion d’intoxication, appelez le <b>Centre Antipoisons : 070 245 245</b> (24 h/24),
  ou le 112 en cas d’urgence. Gardez un échantillon de ce qui a été mangé.</li>
  <li>Cuisez toujours bien les champignons sauvages. Mangez-en en quantité modérée, et uniquement des
  exemplaires frais et fermes.</li>
  <li>Évitez les bords de route, les sites industriels et les champs susceptibles d’être traités.</li>
  <li>Cueillez de façon responsable : coupez ou tournez délicatement, laissez les petits et les vieux
  exemplaires, ne ratissez jamais la litière, ne prenez que ce que vous mangerez et restez sur les chemins
  quand c’est obligatoire.</li>
</ul>`,
};

const RULES_ALL = {
  en: {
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
  },
  fr: {
    1: {
      name: 'Flandre',
      text: `En Flandre, la cueillette de champignons dans les forêts et les zones naturelles nécessite en général
    l’autorisation du propriétaire ou du gestionnaire (décret forestier / décret nature) et est interdite dans
    les réserves naturelles. Certaines forêts publiques gérées par l’Agentschap voor Natuur en Bos tolèrent de
    petites quantités pour usage personnel le long des chemins ouverts — vérifiez les panneaux à l’entrée ou
    auprès du gestionnaire (ANB, Natuurpunt, commune).`,
    },
    2: {
      name: 'Wallonie',
      text: `En Wallonie, le Code forestier permet aux gestionnaires de réglementer la cueillette. Dans de nombreuses
    forêts publiques, la cueillette d’une petite quantité pour la consommation personnelle est tolérée là où elle
    n’est pas interdite, mais les règles varient selon la commune et le cantonnement du DNF (Département de la
    Nature et des Forêts). Elle est interdite dans les réserves naturelles et sur les terrains privés sans
    autorisation. Respectez les fermetures pour la chasse en automne (panneaux « chasse »).`,
    },
    3: {
      name: 'Bruxelles',
      text: `En Région de Bruxelles-Capitale (y compris la partie bruxelloise de la forêt de Soignes), la cueillette
    de champignons n’est en général pas autorisée dans les forêts et les réserves naturelles. Consultez les
    règles de Bruxelles Environnement avant de cueillir dans les parcs.`,
    },
  },
};

export const SAFETY = SAFETY_ALL[LANG] || SAFETY_ALL.en;
export const REGION_RULES = RULES_ALL[LANG] || RULES_ALL.en;
