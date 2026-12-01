/** Model catalog used when the test installs its own llm/stream plugin. */
export function fixtureCompletionModels<Model extends { id: string }>(models: Model[]) {
  return {
    id: 'llm-pi-ai',
    config: {
      providers: {
        fixture: {
          api: 'openai-completions',
          baseURL: 'http://127.0.0.1:9',
          apiKeyEnv: 'NANO_TEST_KEY',
          models,
        },
      },
    },
  };
}
