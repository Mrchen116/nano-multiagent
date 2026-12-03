import * as React from 'react';
import * as Jsx from 'react/jsx-runtime';
import * as Dom from 'react-dom';
import * as DomClient from 'react-dom/client';
import * as Cordis from '@deepseek-ai/cordis';
import * as Store from '@deepseek-ai/dsh-client-store';
import * as Slots from '@deepseek-ai/dsh-client-ui-slots';
import * as Primitives from '@deepseek-ai/dsh-client-ui-primitives';
import * as Dockkit from '@deepseek-ai/dsh-client-ui-dockkit';
import * as Zod from 'zod';

export const staticModules = {
  'react': React, 'react/jsx-runtime': Jsx, 'react-dom': Dom, 'react-dom/client': DomClient,
  '@deepseek-ai/cordis': Cordis, '@deepseek-ai/dsh-client-store': Store,
  '@deepseek-ai/dsh-client-ui-slots': Slots, '@deepseek-ai/dsh-client-ui-primitives': Primitives,
  '@deepseek-ai/dsh-client-ui-dockkit': Dockkit, 'zod': Zod,
};
