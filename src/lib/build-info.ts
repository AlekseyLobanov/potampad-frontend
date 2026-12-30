export function buildInfo(
  version: string | undefined,
  frontend: string | undefined,
  backend: string | undefined,
) {
  const valid = (value: string | undefined) =>
    value && /^[a-f0-9]{40}(-dirty)?$/.test(value) ? value : 'unknown';
  const short = (value: string | undefined) =>
    value && valid(value) !== 'unknown'
      ? value.slice(0, 8) + (value.endsWith('-dirty') ? '-dirty' : '')
      : 'unknown';
  return {
    label: version
      ? 'PotamPad v' + version.replace(/^v/, '')
      : `PotamPad · Web ${short(frontend)} · Server ${short(backend)}`,
    frontend: valid(frontend),
    backend: valid(backend),
  };
}
