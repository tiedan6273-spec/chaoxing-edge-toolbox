import { UPDATE_REPOSITORY, isReleaseVersion, type BuildInfo } from './types';

export { UPDATE_API_ORIGIN } from './types';

export function createBuildInfo(version: string, environment: Record<string, string | undefined>): BuildInfo {
  const commit = (environment.TOOLBOX_BUILD_COMMIT ?? environment.GITHUB_SHA)?.toLowerCase();
  if (!commit || !/^[a-f\d]{40}$/.test(commit)) return { version, source: 'local' };
  let source: BuildInfo['source'] = 'local';
  if (environment.GITHUB_ACTIONS === 'true' && environment.GITHUB_REPOSITORY === UPDATE_REPOSITORY) {
    if (isReleaseVersion(version) && environment.GITHUB_REF === `refs/tags/v${version}`) source = 'github-release';
    if (environment.GITHUB_REF === 'refs/heads/main') source = 'github-actions';
  }
  return { version, source, commit };
}
