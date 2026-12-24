export function scmGroupKey(handle: number | string, groupId: string): string {
  return JSON.stringify([handle, groupId]);
}
