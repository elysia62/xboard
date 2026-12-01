const installer =
  "https://raw.githubusercontent.com/cedar2025/xboard-node/dev/install.sh";

const shellArgument = (value: string) =>
  `'${value.replaceAll("'", "'\"'\"'")}'`;

export function machineInstallCommand(
  panel: string,
  token: string,
  machineId: number,
): string {
  return `curl -fsSL ${installer} | sudo bash -s -- --mode machine --panel ${shellArgument(new URL(panel).origin)} --token ${shellArgument(token)} --machine-id ${machineId}`;
}
