import { describe, expect, it } from "vitest";
import { createError } from "../src/runtime/index.js";

// The client copy of createError already answers a null or undefined input with a ResuxError. The server copy used to
// throw a TypeError reading `.message` off null, so the same call was a 500 on the server and a clean error in the
// browser. Null is outside the signature; tolerating it changes nothing documented, and it makes the two copies one
// rule.
describe("createError with a null or undefined input", () => {
  it("returns a ResuxError instead of throwing a TypeError", () => {
    for (const input of [null, undefined]) {
      const error = createError(input as unknown as Partial<Error>);
      expect(error).toBeInstanceOf(Error);
      expect(error.name).toBe("ResuxError");
      expect(error.message).toBe("Resux error");
      expect(error.statusCode).toBeUndefined();
    }
  });

  it("still reads every field of a partial error object", () => {
    const error = createError({
      message: "nope",
      name: "CustomError",
      statusCode: 418,
      statusMessage: "teapot",
      fatal: true,
      data: { id: 7 },
    });
    expect(error.message).toBe("nope");
    expect(error.name).toBe("CustomError");
    expect(error.statusCode).toBe(418);
    expect(error.statusMessage).toBe("teapot");
    expect(error.fatal).toBe(true);
    expect(error.data).toEqual({ id: 7 });
  });
});
