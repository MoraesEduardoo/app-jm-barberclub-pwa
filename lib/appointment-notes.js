/**
 * Extrai e separa os produtos de barbearia ([PRODUTO:...]) e itens de conveniência ([CONVENIENCIA:...])
 * das notas livres de um agendamento.
 *
 * Mantido em módulo puro sem dependências de UI para preservar o code-splitting
 * de componentes pesados como AddProductSheet na tela de Agenda.
 */
export function parseAppointmentNotes(notes) {
  if (!notes) {
    return {
      cleanNotes: '',
      products: [],
      regularProducts: [],
      convenienceProducts: [],
    };
  }
  const lines = String(notes).split('\n');
  const products = [];
  const regularProducts = [];
  const convenienceProducts = [];
  const otherLines = [];

  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    const match = trimmed.match(
      /^\[(PRODUTO|CONVENIENCIA):([^:]+):(\d+):([0-9.]+)(?::([0-9.]+))?\]\s*(.*)$/
    );
    if (match) {
      const tagType = match[1];
      const isConvenience = tagType === 'CONVENIENCIA';
      const qty = parseInt(match[3], 10) || 1;
      const unitPrice = parseFloat(match[4]) || 0;
      const unitCostPrice = match[5] !== undefined ? parseFloat(match[5]) || 0 : 0;
      const labelText = match[6] || `${qty}x ${isConvenience ? 'Conveniência' : 'Produto'}`;
      const itemObj = {
        key: `${match[2]}-${idx}`,
        rawLine: trimmed,
        productId: match[2],
        quantity: qty,
        unitPrice,
        unitCostPrice,
        subtotal: Number((qty * unitPrice).toFixed(2)),
        totalCost: Number((qty * unitCostPrice).toFixed(2)),
        isConvenience,
        category: isConvenience ? 'conveniencia' : 'barbearia',
        label: labelText,
      };
      products.push(itemObj);
      if (isConvenience) {
        convenienceProducts.push(itemObj);
      } else {
        regularProducts.push(itemObj);
      }
    } else if (trimmed) {
      otherLines.push(line);
    }
  });

  return {
    cleanNotes: otherLines.join('\n').trim(),
    products,
    regularProducts,
    convenienceProducts,
  };
}
