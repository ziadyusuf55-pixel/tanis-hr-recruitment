import { describe, expect, it } from "vitest";
import { shouldRunHourlyJobs } from "./scheduler";

describe("shouldRunHourlyJobs", () => {
  it("runs by default only in production", () => {
    expect(shouldRunHourlyJobs({ NODE_ENV: "production" })).toBe(true);
    expect(shouldRunHourlyJobs({ NODE_ENV: "development" })).toBe(false);
    expect(shouldRunHourlyJobs({})).toBe(false);
  });

  it("honors explicit RUN_JOBS overrides", () => {
    expect(shouldRunHourlyJobs({ NODE_ENV: "development", RUN_JOBS: "true" })).toBe(true);
    expect(shouldRunHourlyJobs({ NODE_ENV: "production", RUN_JOBS: "false" })).toBe(false);
  });
});
