import { describe, expect, it } from "vitest";
import { describeSportsObjective, identifySportsProfile, shouldTrackSoccerBall } from "@/lib/video/sports";

describe("sports context for action framing", () => {
  it("recognizes common sports from Spanish or English clip context", () => {
    expect(identifySportsProfile("Fútbol: el portero detiene el penalti y viene el gol" )?.sport).toBe("soccer");
    expect(identifySportsProfile("Baloncesto NBA, triple en el último segundo")?.sport).toBe("basketball");
    expect(identifySportsProfile("Wimbledon: saque, rally y punto de partido")?.sport).toBe("tennis");
    expect(identifySportsProfile("NFL touchdown after the quarterback escapes the tackle")?.sport).toBe("american-football");
    expect(identifySportsProfile("Balonmano: gol en el último segundo después del ataque")?.sport).toBe("handball");
    expect(identifySportsProfile("Natación, final olímpica de 100 metros estilo libre")?.sport).toBe("swimming");
    expect(identifySportsProfile("Aston Villa 2-1 Manchester City. El doblete de Jackson: gol y remate para sentenciar el partido.")?.sport).toBe("soccer");
    expect(identifySportsProfile("La conversación trata de problemas entre amigos")).toBeNull();
  });

  it("describes the inferred objective without claiming an unconfirmed ball track", () => {
    const basketball = identifySportsProfile("Baloncesto NBA, triple en el último segundo");
    expect(describeSportsObjective(basketball)).toBe("Jugadores y jugada de baloncesto");
    expect(describeSportsObjective(identifySportsProfile("Fútbol y gol"), { soccerBallConfirmed: true })).toBe("Balón y jugada de fútbol");
    expect(describeSportsObjective(basketball, { manualTargets: 2 })).toBe("Sujetos marcados");
  });

  it("uses the soccer ball detector only for soccer auto mode or an explicit ball choice", () => {
    expect(shouldTrackSoccerBall("auto", "soccer")).toBe(true);
    expect(shouldTrackSoccerBall("auto", "basketball")).toBe(false);
    expect(shouldTrackSoccerBall("auto", null)).toBe(false);
    expect(shouldTrackSoccerBall("ball", null)).toBe(true);
    expect(shouldTrackSoccerBall("action", "soccer")).toBe(false);
  });
});
