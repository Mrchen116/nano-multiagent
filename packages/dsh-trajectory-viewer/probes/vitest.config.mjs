// Opt-in feasibility probe; exercise the built shell and published UI registrations.
export default {
  test: {
    include: ['packages/dsh-trajectory-viewer/probes/*.probe.ts'],
    testTimeout: 15000,
    server: { deps: { inline: true } },
  },
};
