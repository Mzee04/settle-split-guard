import { describe, expect, it } from "vitest";
import { explainServFailure } from "./errors";

describe("explainServFailure", () => {
  it("maps a 402 credits estimate to a short message without the provider's dollar figures", () => {
    const error = Object.assign(new Error("Insufficient credits for this request: estimated maximum cost is $17.27 but your balance is $10.71."), {
      status: 402,
    });
    const explained = explainServFailure(error);
    expect(explained.status).toBe(402);
    expect(explained.message).toMatch(/remaining credits/);
    expect(explained.message).not.toMatch(/\$/);
  });
});
