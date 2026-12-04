// Build-time schema for previously published nano-1 cards.
import { defineAction, defineComponent } from '@openuidev/react-lang';
import { openuiLibrary } from '@openuidev/react-ui/genui-lib';
import { z } from 'zod';

const continueButton = defineComponent({
  name: 'ContinueButton',
  description: 'Submit the visible label and current choices as a new user message. Use a unique static id and a clear static label naming the intended next step.',
  props: z.object({ id: z.string(), label: z.string() }),
  component: () => null,
});

const upstreamForm = openuiLibrary.components.Form;
const form = defineComponent({
  ...upstreamForm,
  props: upstreamForm.props.extend({
    buttons: z.union([upstreamForm.props.shape.buttons, continueButton.ref]),
  }),
});

const composeMessage = defineAction({
  name: 'ComposeMessage',
  description: 'Place the current text in the signed-in user’s composer for an explicit Nano IM conversation id. Local adoption only: never sends a message or asks an Agent. Existing draft conflicts require the user to choose replacement.',
  params: z.object({ target: z.string(), text: z.string() }),
});

export const legacyCardSchema = openuiLibrary.extend({
  actions: { add: [composeMessage] },
  components: { add: [{ component: continueButton, slots: ['Card.children'] }], override: [form] },
}).toJSONSchema();
