export type SportsFocus = "team" | "rally" | "combat" | "collision" | "individual" | "vehicle";
export type SportsDiscipline =
  | "soccer"
  | "basketball"
  | "tennis"
  | "volleyball"
  | "baseball"
  | "hockey"
  | "rugby"
  | "american-football"
  | "combat-sports"
  | "power-slap"
  | "collision-sport"
  | "motorsport"
  | "athletics"
  | "cycling"
  | "cricket"
  | "golf"
  | "handball"
  | "table-tennis"
  | "badminton"
  | "swimming"
  | "skiing";

export type SportsProfile = {
  sport: SportsDiscipline;
  label: string;
  focus: SportsFocus;
  confidence: number;
};

/** The ball model is football-specific; auto mode needs a recognized soccer profile, while an explicit choice wins. */
export function shouldTrackSoccerBall(targetMode: "auto" | "ball" | "action", sport: SportsDiscipline | null, legacyRequest = false) {
  return targetMode !== "action" && (legacyRequest || targetMode === "ball" || (targetMode === "auto" && sport === "soccer"));
}

type SportRule = Omit<SportsProfile, "confidence"> & { cues: Array<{ pattern: RegExp; weight: number }> };

const SPORTS: SportRule[] = [
  {
    sport: "collision-sport", label: "RUNIT / Run Nation", focus: "collision",
    cues: [
      { pattern: /\brunit\b|\brun it straight\b|\brunit championship league\b|\brunit league\b|\brun nation championship\b/, weight: 7 },
      { pattern: /\brunner and tackler\b|\brunner versus tackler\b|\bone runner one tackler\b|\bcollision sport\b|\brun it straight challenge\b/, weight: 3 },
      { pattern: /\brnc\b.*\b(runner|tackler|collision|run it straight)\b|\b(runner|tackler|collision|run it straight)\b.*\brnc\b/, weight: 5 },
    ],
  },
  {
    sport: "power-slap", label: "Power Slap", focus: "combat",
    cues: [
      { pattern: /\bpower slap\b|\bslap fighting\b|\bslap fight\b|\bslap league\b|\bslap championship\b|\bopen hand slap\b/, weight: 7 },
      { pattern: /\bstriker\b|\bslap contest\b|\bslap match\b/, weight: 2 },
    ],
  },
  {
    sport: "american-football", label: "fútbol americano", focus: "team",
    cues: [
      { pattern: /\bamerican football\b|\bfutbol americano\b/, weight: 6 },
      { pattern: /\bnfl\b|\bsuper bowl\b|\btouchdown\b|\bquarterback\b|\bgridiron\b|\bfield goal\b/, weight: 4 },
      { pattern: /\bfirst down\b|\bline of scrimmage\b|\binterception\b/, weight: 2 },
    ],
  },
  {
    sport: "soccer", label: "fútbol", focus: "team",
    cues: [
      { pattern: /\bsoccer\b|\bfutbol\b/, weight: 4 },
      { pattern: /\bfifa\b|\buefa\b|\bmls\b|\bpremier league\b|\bla liga\b|\bchampions league\b|\bmundial de clubes\b/, weight: 4 },
      { pattern: /\baston villa\b|\bmanchester city\b|\bman city\b|\bmanchester united\b|\bman utd\b|\bliverpool\b|\barsenal\b|\bchelsea\b|\btottenham\b|\bnewcastle united\b|\bwest ham\b|\bnottingham forest\b|\breal madrid\b|\bbarcelona\b|\batletico madrid\b|\bbayern munich\b|\bborussia dortmund\b|\bbayer leverkusen\b|\bparis saint germain\b|\bpsg\b|\bjuventus\b|\binter milan\b|\bac milan\b|\bnapoli\b|\bajax\b|\bbenfica\b|\bporto\b|\bboca juniors\b|\briver plate\b|\bflamengo\b|\bpalmeiras\b|\batletico nacional\b|\bmillonarios\b|\bamerica de cali\b|\bdeportivo cali\b|\bjunior de barranquilla\b|\bindependiente medellin\b|\bclub america\b|\bchivas\b|\btigres\b|\bmonterrey\b|\bcruz azul\b/, weight: 4 },
      { pattern: /\bfootball\b/, weight: 1 },
      { pattern: /\bgol\b|\bgoal\b|\bpenal(?:ti|ty)?\b|\bportero\b|\barquero\b|\bdelantero\b|\boffside\b|\bfuer[a]? de juego\b|\bvar\b|\bcorners?\b|\btiro de esquina\b/, weight: 2 },
      { pattern: /\bdoblete\b|\bhat trick\b|\bbrace\b/, weight: 2.5 },
      { pattern: /\banoto\b|\banota\b|\bmarco\b|\bmarcador\b|\bempato\b|\badelanto\b|\bremate\b/, weight: 1.5 },
    ],
  },
  {
    sport: "basketball", label: "baloncesto", focus: "team",
    cues: [
      { pattern: /\bbasketball\b|\bbaloncesto\b|\bbasquet\b|\bnba\b|\bwnba\b/, weight: 5 },
      { pattern: /\btriple\b|\bdunk\b|\bclavada\b|\bcanasta\b|\brebote\b|\btiro libre\b|\bfree throw\b|\bmate\b/, weight: 2 },
    ],
  },
  {
    sport: "tennis", label: "tenis", focus: "rally",
    cues: [
      { pattern: /\btennis\b|\btenis\b|\bwimbledon\b|\batp\b|\bwta\b|\braqueta\b|\bracket\b/, weight: 5 },
      { pattern: /\bace\b|\bsaque\b|\bservicio\b|\bbreak point\b|\btie break\b|\btiebreak\b|\bset point\b/, weight: 1.5 },
    ],
  },
  {
    sport: "volleyball", label: "voleibol", focus: "rally",
    cues: [
      { pattern: /\bvolleyball\b|\bvoleibol\b|\bvoley\b/, weight: 5 },
      { pattern: /\blibero\b|\blibera\b|\bremate\b|\bbloqueo\b|\bset point\b/, weight: 1.5 },
    ],
  },
  {
    sport: "baseball", label: "béisbol", focus: "team",
    cues: [
      { pattern: /\bbaseball\b|\bbeisbol\b|\bmlb\b/, weight: 5 },
      { pattern: /\bjonron\b|\bhome run\b|\bpitcher\b|\bbateador\b|\binning\b|\bbatazo\b|\bstrikeout\b/, weight: 2 },
    ],
  },
  {
    sport: "hockey", label: "hockey", focus: "team",
    cues: [
      { pattern: /\bhockey\b|\bnhl\b|\bpuck\b|\bdisco de hockey\b/, weight: 5 },
      { pattern: /\bpenalty kill\b|\bpower play\b|\bportero\b/, weight: 1 },
    ],
  },
  {
    sport: "rugby", label: "rugby", focus: "team",
    cues: [
      { pattern: /\brugby\b|\bscrum\b|\bruck\b|\blineout\b/, weight: 5 },
      { pattern: /\btry\b|\bconversion\b|\btackle\b/, weight: 1.5 },
    ],
  },
  {
    sport: "combat-sports", label: "deportes de combate", focus: "combat",
    cues: [
      { pattern: /\bmma\b|\bufc\b|\bboxeo\b|\bboxing\b|\bkickboxing\b|\bmuay thai\b|\bwrestling\b|\blucha libre\b/, weight: 5 },
      { pattern: /\bknockout\b|\bknock down\b|\bground and pound\b|\bround\b|\brounds\b|\bko\b|\btko\b/, weight: 1.5 },
    ],
  },
  {
    sport: "motorsport", label: "automovilismo", focus: "vehicle",
    cues: [
      { pattern: /\bformula 1\b|\bf1\b|\bnascar\b|\bindycar\b|\bmotogp\b|\bmoto gp\b|\bmotocross\b|\brally racing\b/, weight: 5 },
      { pattern: /\bpit stop\b|\bpole position\b|\bparrilla de salida\b|\bvueltas\b|\bgran premio\b/, weight: 2 },
    ],
  },
  {
    sport: "athletics", label: "atletismo", focus: "individual",
    cues: [
      { pattern: /\bathletics\b|\batletismo\b|\btrack and field\b|\bmarathon\b|\bmaraton\b|\bsprint\b|\bhurdles\b/, weight: 4 },
      { pattern: /\b100 ?m(?:etros)?\b|\b200 ?m(?:etros)?\b|\b400 ?m(?:etros)?\b|\brelay\b|\bpost[a]?\b|\bsalto de altura\b|\blong jump\b/, weight: 2 },
    ],
  },
  {
    sport: "cycling", label: "ciclismo", focus: "individual",
    cues: [
      { pattern: /\bcycling\b|\bciclismo\b|\btour de france\b|\bgiro d'italia\b|\bvuelta a espana\b|\bpeloton\b/, weight: 5 },
      { pattern: /\bsprint final\b|\betapa\b|\bciclista\b|\bbicicleta\b/, weight: 1.5 },
    ],
  },
  {
    sport: "cricket", label: "críquet", focus: "team",
    cues: [
      { pattern: /\bcricket\b|\bcriquet\b|\bipl\b|\bwicket\b|\bbowler\b|\bbatsman\b|\bbatter\b/, weight: 5 },
      { pattern: /\binnings\b|\bwicket keeper\b|\bsix\b|\bfour runs\b/, weight: 1.5 },
    ],
  },
  {
    sport: "golf", label: "golf", focus: "individual",
    cues: [
      { pattern: /\bgolf\b|\bpga\b|\blpga\b|\bmasters tournament\b|\bthe open championship\b/, weight: 5 },
      { pattern: /\bbirdie\b|\beagle\b|\bbogey\b|\bputt\b|\bgreen\b/, weight: 1.5 },
    ],
  },
  {
    sport: "handball", label: "balonmano", focus: "team",
    cues: [
      { pattern: /\bhandball\b|\bbalonmano\b/, weight: 5 },
      { pattern: /\bpivote\b|\bextremo\b|\bsiete metros\b|\b7 metros\b/, weight: 1.5 },
    ],
  },
  {
    sport: "table-tennis", label: "tenis de mesa", focus: "rally",
    cues: [
      { pattern: /\btable tennis\b|\btenis de mesa\b|\bping pong\b/, weight: 5 },
      { pattern: /\bping\b|\bpong\b|\bserve\b|\bsaque\b/, weight: 1 },
    ],
  },
  {
    sport: "badminton", label: "bádminton", focus: "rally",
    cues: [
      { pattern: /\bbadminton\b|\bvolante\b/, weight: 5 },
      { pattern: /\bshuttlecock\b|\bsmash\b|\braqueta\b/, weight: 1.5 },
    ],
  },
  {
    sport: "swimming", label: "natación", focus: "individual",
    cues: [
      { pattern: /\bswimming\b|\bnatacion\b|\bnatacion artistica\b|\bfreestyle swimming\b/, weight: 5 },
      { pattern: /\bbutterfly stroke\b|\bbackstroke\b|\bbreaststroke\b|\bmedley relay\b|\bestilo libre\b|\bestilo mariposa\b/, weight: 2 },
    ],
  },
  {
    sport: "skiing", label: "esquí", focus: "individual",
    cues: [
      { pattern: /\bskiing\b|\besqui\b|\bski jumping\b|\bsnowboarding\b|\bsnowboard\b/, weight: 5 },
      { pattern: /\bslalom\b|\bdownhill\b|\bhalfpipe\b|\bfreestyle skiing\b/, weight: 1.5 },
    ],
  },
];

/** Infers the sport from clip language and metadata without allowing one generic word to decide the result. */
export function identifySportsProfile(text: string): SportsProfile | null {
  const normalized = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (!normalized) return null;
  const ranked = SPORTS.map((rule) => ({
    rule,
    score: rule.cues.reduce((sum, cue) => sum + (cue.pattern.test(normalized) ? cue.weight : 0), 0),
  })).sort((a, b) => b.score - a.score);
  const best = ranked[0];
  const runnerUp = ranked[1];
  if (!best || best.score < 3 || (runnerUp && best.score - runnerUp.score < 1 && best.score < 6)) return null;
  return {
    sport: best.rule.sport,
    label: best.rule.label,
    focus: best.rule.focus,
    confidence: Math.min(1, best.score / (best.score + (runnerUp?.score ?? 0) + 2)),
  };
}

export function describeSportsObjective(profile: SportsProfile | null, options: { targetMode?: "auto" | "ball" | "action"; manualTargets?: number; soccerBallConfirmed?: boolean } = {}) {
  if ((options.manualTargets ?? 0) > 0) return (options.manualTargets ?? 0) > 1 ? "Sujetos marcados" : "Sujeto marcado";
  if (options.soccerBallConfirmed) return "Balón y jugada de fútbol";
  if (!profile) return options.targetMode === "ball" ? "Movimiento principal (balón solicitado)" : "Acción principal";
  switch (profile.focus) {
    case "team": return `Jugadores y jugada de ${profile.label}`;
    case "rally": return `Rally y jugadores de ${profile.label}`;
    case "combat": return `Peleadores y combate de ${profile.label}`;
    case "collision": return "Corredor, placador y choque de RUNIT / Run Nation";
    case "vehicle": return `Vehículos y carrera de ${profile.label}`;
    case "individual": return `Deportista y prueba de ${profile.label}`;
  }
}
