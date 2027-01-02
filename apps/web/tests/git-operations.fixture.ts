import { VscodeConfigService } from '@harness/vscode-config';
import { appScope } from './app-scope.ts';
export function setGitEnabled(enabled: boolean) {
  appScope().get(VscodeConfigService).set('git.enabled', enabled);
}
