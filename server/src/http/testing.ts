// Test helper: a clock whose sleep advances time instantly and records every wait. Not used by the app.
export function fakeClock(start = 0) {
  let now = start;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => now,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      now += ms;
    },
    set: (iso: string) => void (now = Date.parse(iso)),
  };
}
