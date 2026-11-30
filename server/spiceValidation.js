const maxNetlistLength = 12_000;
const maxLineCount = 128;
const elementPattern = /^([VRC][A-Za-z0-9_-]{0,31})\s+([A-Za-z0-9_+-]{1,32})\s+([A-Za-z0-9_+-]{1,32})\s+(.+)$/i;
const passiveValuePattern = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(?:meg|[tgkmunpf])?$/i;
const voltageValuePattern = /^(?:dc\s+)?[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(?:meg|[tgkmunpf])?$/i;

const invalidResult = (error) => ({ ok: false, error });

export const validateSpiceNetlist = (value) => {
  const source = String(value || '').replace(/\r\n?/g, '\n').trim();
  if (!source) return invalidResult('Informe uma netlist SPICE.');
  if (source.length > maxNetlistLength) return invalidResult('A netlist excede o tamanho permitido.');
  if (source.includes('\0')) return invalidResult('A netlist contém caracteres inválidos.');

  const lines = source.split('\n');
  if (lines.length > maxLineCount) return invalidResult('A netlist possui linhas demais.');

  const componentLines = [];
  let hasVoltageSource = false;
  let hasPassiveComponent = false;

  for (const [index, rawLine] of lines.entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith('*') || line.startsWith(';')) continue;
    if (line.startsWith('.')) {
      return invalidResult(`Diretivas SPICE não são permitidas na linha ${index + 1}.`);
    }

    const match = line.match(elementPattern);
    if (!match) {
      return invalidResult(`Elemento inválido na linha ${index + 1}. Use apenas fontes DC, resistores e capacitores.`);
    }

    const [, name, nodeA, nodeB, rawValue] = match;
    const kind = name[0].toUpperCase();
    const normalizedValue = rawValue.trim().replace(/\s+/g, ' ');
    const valueIsValid = kind === 'V'
      ? voltageValuePattern.test(normalizedValue)
      : passiveValuePattern.test(normalizedValue);

    if (!valueIsValid) {
      return invalidResult(`Valor inválido na linha ${index + 1}.`);
    }

    hasVoltageSource ||= kind === 'V';
    hasPassiveComponent ||= kind === 'R' || kind === 'C';
    componentLines.push(`${name} ${nodeA} ${nodeB} ${normalizedValue}`);
  }

  if (!componentLines.length || !hasVoltageSource || !hasPassiveComponent) {
    return invalidResult('Use ao menos uma fonte DC e um resistor ou capacitor.');
  }

  return {
    ok: true,
    netlist: ['* ArchiLyra validated circuit', ...componentLines, '.end', ''].join('\n'),
  };
};
