import { describe, expect, it } from "vitest";
import { fixCoverAccents } from "./cover-accents";

const es = { language: "es" };

describe("tildes del texto de la miniatura", () => {
  it("corrige palabras que no existen sin tilde", () => {
    expect(fixCoverAccents("HUELE MAL Y VAS AL GINECOLOGO", es)).toBe("HUELE MAL Y VAS AL GINECÓLOGO");
    expect(fixCoverAccents("TAMBIEN LLORO DESPUES", es)).toBe("TAMBIÉN LLORO DESPUÉS");
    expect(fixCoverAccents("EL FIN DE LA RELACION", es)).toBe("EL FIN DE LA RELACIÓN");
    expect(fixCoverAccents("tu corazon lo sabe", es)).toBe("tu corazón lo sabe");
  });

  it("acentúa las interrogativas al abrir una pregunta o tras una preposición", () => {
    expect(fixCoverAccents("¿POR QUE ESE ABRAZO INCOMODA?", es)).toBe("¿POR QUÉ ESE ABRAZO INCOMODA?");
    expect(fixCoverAccents("¿COMO PASO DEL PIROPO AL SI?", es)).toBe("¿CÓMO PASO DEL PIROPO AL SI?");
    expect(fixCoverAccents("¿QUIEN DOMINO EL CHOQUE?", es)).toBe("¿QUIÉN DOMINO EL CHOQUE?");
    expect(fixCoverAccents("¡CUANTO DINERO PERDIO!", es)).toBe("¡CUÁNTO DINERO PERDIO!");
  });

  it("no toca lo que está bien ni lo que puede ser otra palabra", () => {
    expect(fixCoverAccents("¿QUÉ LE DIJO A SU MAMÁ?", es)).toBe("¿QUÉ LE DIJO A SU MAMÁ?");
    // «que» sin pregunta, «como» verbo, «paso» sustantivo, «medico» verbo: quedan igual.
    expect(fixCoverAccents("LO QUE PASO COMO UN MEDICO", es)).toBe("LO QUE PASO COMO UN MEDICO");
    expect(fixCoverAccents("¿LO QUE PASO FUE REAL?", es)).toBe("¿LO QUE PASO FUE REAL?");
  });

  it("usa el texto del propio clip cuando lo escribe con tilde", () => {
    const context = "Dijo que el abogado cobró una fortuna y que fue un escándalo. El abogado no volvió.";
    expect(fixCoverAccents("EL ESCANDALO DEL ABOGADO", { language: "es", context })).toBe("EL ESCÁNDALO DEL ABOGADO");
    // Si el clip también escribe la palabra sin tilde, no se arriesga.
    expect(fixCoverAccents("EL ESCANDALO", { language: "es", context: `${context} el escandalo` })).toBe("EL ESCANDALO");
  });

  it("respeta mayúsculas y signos, y deja otros idiomas en paz", () => {
    expect(fixCoverAccents("¡Tambien!", es)).toBe("¡También!");
    expect(fixCoverAccents("WHY DID HE QUIT", { language: "english" })).toBe("WHY DID HE QUIT");
    expect(fixCoverAccents("TAMBIEN", { language: "english" })).toBe("TAMBIEN");
  });

  it("sin idioma, solo actúa si el texto parece español", () => {
    expect(fixCoverAccents("¿POR QUE LLORO TANTO?")).toBe("¿POR QUÉ LLORO TANTO?");
    expect(fixCoverAccents("WHY DID HE CRY")).toBe("WHY DID HE CRY");
  });
});
