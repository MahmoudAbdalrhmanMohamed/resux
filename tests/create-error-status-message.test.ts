import { describe, expect, it } from "vitest";
import { createError } from "resuxjs/runtime";

describe("createError statusMessage", () => {
  it("accepts statusMessage and keeps it on the error, like $fetch errors", () => {
    const error = createError({ statusCode: 404, statusMessage: "Not Found", message: "Missing" });
    expect(error.statusCode).toBe(404);
    expect(error.statusMessage).toBe("Not Found");
    expect(error.message).toBe("Missing");
  });

  it("ignores a non-string statusMessage", () => {
    const error = createError({ statusCode: 400, statusMessage: 5 as unknown as string });
    expect(error.statusMessage).toBeUndefined();
  });
});
