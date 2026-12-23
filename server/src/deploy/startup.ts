/* eslint-disable no-console -- startup log lines are the point of this module */
import {
  applyPlatformDefaults,
  productionConfigProblems,
  productionConfigWarnings,
} from './productionConfig.js';

/**
 * Called first thing at startup. Fills platform defaults, logs warnings, and
 * exits with a clear message when production config is unsafe or incomplete.
 */
export function checkDeployConfig(env: NodeJS.ProcessEnv = process.env): void {
  applyPlatformDefaults(env);
  for (const warning of productionConfigWarnings(env)) {
    console.warn(JSON.stringify({ event: 'config_warning', message: warning }));
  }
  const problems = productionConfigProblems(env);
  if (problems.length > 0) {
    console.error(
      JSON.stringify({
        event: 'config_refused',
        message: 'Refusing to start in production. Fix these settings:',
        problems,
      }),
    );
    process.exit(1);
  }
}
