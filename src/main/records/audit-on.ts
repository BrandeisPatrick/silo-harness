// Whether this Mac keeps an audit log. It is on unless your own settings.json says `"audit": { "off": true }`; a project's
// file has no say (config/project-scope.ts). Every writer of a line asks here and nowhere else.

import type { AppConfig } from '../../shared/types';

export const auditOn = (cfg: Pick<AppConfig, 'audit'>): boolean => cfg.audit?.off !== true;
