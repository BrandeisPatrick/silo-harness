// Modules that come before this one in the app's order (docs/architecture.md) cannot ask the policy themselves: what they
// have to ask before they use something is given to them here, so whoever loads the config has it in place.

import { gateSites } from '../browser';
import { gateMachines } from '../machines';
import { gatePlugins } from '../workspace';
import { policy } from './policy';

gatePlugins((source) => policy.why('plugin', source));
gateMachines(() => policy.why('feature', 'machines'));
gateSites((url) => policy.why('feature', 'browser') ?? policy.why('web', url));

export { policy };
