// The number of runs for the property based tests. Set the PROPERTY_TEST_MULTIPLIER
// environment variable to do more runs; see .github/workflows/property_tests.yml.
const MULTIPLIER = Number(process.env.PROPERTY_TEST_MULTIPLIER ?? "") || 1;

export const getNumRuns = (numRuns: number): number => numRuns * MULTIPLIER;

// In ms; property based tests can take a few seconds, and CI can be slower
export const PROPERTY_TEST_TIMEOUT = 30_000 * MULTIPLIER;
