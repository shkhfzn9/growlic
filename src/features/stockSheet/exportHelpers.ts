import { IStockSheetRow } from './types';
import {
  calculateRowUsageAndBalance,
  computeItemHealthSummaries,
  formatCurrency,
  formatMonthLabel,
  formatQuantityWithUnit,
  formatReceiptDate,
  formatUnitRate,
  getDayCellDisplay,
  groupItemsByCategory,
  roundCurrency,
} from './helpers';

function escapeXml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Exports the Stock Sheet as an Excel SpreadsheetML (.xls) file preserving the exact layout:
 * | ITEM | QUANTITY | Date (spanning receipt date + days 1..daysInMonth) |
 * followed by a Balance Summary section below the register table.
 */
export function downloadStockSheetExcel(options: {
  monthKey: string;
  daysInMonth: number;
  rows: IStockSheetRow[];
  restaurantName: string;
}) {
  const { monthKey, daysInMonth, rows, restaurantName } = options;
  const monthLabel = formatMonthLabel(monthKey);
  const totalCols = 3 + daysInMonth;

  const dayColumnsXml = Array.from({ length: daysInMonth }, () => `<Column ss:Width="26"/>`).join('');

  const headerRow1 = `
    <Row ss:Height="24">
      <Cell ss:MergeDown="1" ss:StyleID="Header"><Data ss:Type="String">ITEM</Data></Cell>
      <Cell ss:MergeDown="1" ss:StyleID="Header"><Data ss:Type="String">QUANTITY</Data></Cell>
      <Cell ss:MergeAcross="${daysInMonth}" ss:StyleID="HeaderDate"><Data ss:Type="String">Date</Data></Cell>
    </Row>`;

  const dayNumCells = Array.from({ length: daysInMonth }, (_, i) => {
    const day = i + 1;
    return `<Cell ss:StyleID="SubHeader"><Data ss:Type="Number">${day}</Data></Cell>`;
  }).join('');

  const headerRow2 = `
    <Row ss:Height="20">
      <Cell ss:Index="3" ss:StyleID="SubHeaderDate"><Data ss:Type="String"></Data></Cell>
      ${dayNumCells}
    </Row>`;

  const groupedRows = groupItemsByCategory(rows);
  const showCategoryBands =
    groupedRows.length > 1 || (groupedRows.length === 1 && groupedRows[0].category !== 'Other');

  const bodyRowsXml = groupedRows
    .map((group) => {
      const catRowXml = showCategoryBands
        ? `
    <Row ss:Height="20">
      <Cell ss:MergeAcross="${totalCols - 1}" ss:StyleID="CategoryBand"><Data ss:Type="String">${escapeXml(group.category.toUpperCase())} (${group.items.length})</Data></Cell>
    </Row>`
        : '';

      const itemRowsXml = group.items
        .map((row) => {
          const qtyText = formatQuantityWithUnit(row.openingQuantity, row.unit);
          const dateText = formatReceiptDate(row.receivedDate);
          const dayCells = Array.from({ length: daysInMonth }, (_, i) => {
            const display = getDayCellDisplay(row, i + 1);
            if (!display) {
              return `<Cell ss:StyleID="DayCell"><Data ss:Type="String"></Data></Cell>`;
            }
            const num = Number(display);
            if (display !== '-' && !Number.isNaN(num)) {
              return `<Cell ss:StyleID="DayCellUsed"><Data ss:Type="Number">${num}</Data></Cell>`;
            }
            return `<Cell ss:StyleID="DayCell"><Data ss:Type="String">${escapeXml(display)}</Data></Cell>`;
          }).join('');

          return `
    <Row ss:Height="22">
      <Cell ss:StyleID="ItemCell"><Data ss:Type="String">${escapeXml(row.itemName)}</Data></Cell>
      <Cell ss:StyleID="QtyCell"><Data ss:Type="String">${escapeXml(qtyText)}</Data></Cell>
      <Cell ss:StyleID="DateCell"><Data ss:Type="String">${escapeXml(dateText)}</Data></Cell>
      ${dayCells}
    </Row>`;
        })
        .join('');

      return catRowXml + itemRowsXml;
    })
    .join('');

  let grandAddedValue = 0;
  let grandLeftValue = 0;
  let hasAnyPriced = false;

  const summaryRowsXml = groupedRows
    .flatMap((group) =>
      group.items.map((row) => {
        const { totalUsed, balance } = calculateRowUsageAndBalance(row);
        const receivedText = formatQuantityWithUnit(row.openingQuantity, row.unit);
        const usedText = formatQuantityWithUnit(totalUsed, row.unit);
        const balanceText = formatQuantityWithUnit(balance, row.unit);
        const dateText = formatReceiptDate(row.receivedDate);
        const rate =
          row.unitPrice !== undefined && row.unitPrice !== null ? Number(row.unitPrice) : null;
        const leftAmount = rate !== null ? roundCurrency(balance * rate) : null;
        const addedAmount = rate !== null ? roundCurrency(row.openingQuantity * rate) : null;
        if (leftAmount !== null && addedAmount !== null) {
          hasAnyPriced = true;
          grandAddedValue += addedAmount;
          grandLeftValue += leftAmount;
        }
        const rateText = rate !== null ? ` (${formatUnitRate(rate, row.unit)})` : '';
        const leftAmountText = leftAmount !== null ? ` (${formatCurrency(leftAmount)})` : '';
        const deliveryLogText =
          row.deliveries && row.deliveries.length > 1
            ? ` | Log: ${row.deliveries
                .map((d) => `${formatReceiptDate(d.receivedDate)} (+${d.quantity})`)
                .join(', ')}`
            : '';
        return `
    <Row ss:Height="20">
      <Cell ss:StyleID="SummaryCell"><Data ss:Type="String">[${escapeXml(group.category)}] ${escapeXml(row.itemName)}</Data></Cell>
      <Cell ss:StyleID="SummaryCell"><Data ss:Type="String">${escapeXml(dateText)}</Data></Cell>
      <Cell ss:StyleID="SummaryCell"><Data ss:Type="String">${escapeXml(receivedText)}${escapeXml(rateText)}${escapeXml(deliveryLogText)}</Data></Cell>
      <Cell ss:MergeAcross="2" ss:StyleID="SummaryCell"><Data ss:Type="String">Used: ${escapeXml(usedText)}</Data></Cell>
      <Cell ss:MergeAcross="2" ss:StyleID="SummaryBold"><Data ss:Type="String">Balance: ${escapeXml(balanceText)}${escapeXml(leftAmountText)}</Data></Cell>
    </Row>`;
      })
    )
    .join('');

  const grandTotalRowXml = hasAnyPriced
    ? `
    <Row ss:Height="22">
      <Cell ss:MergeAcross="2" ss:StyleID="SummaryBold"><Data ss:Type="String">GRAND TOTAL INVENTORY VALUE</Data></Cell>
      <Cell ss:MergeAcross="2" ss:StyleID="SummaryCell"><Data ss:Type="String">Added: ${escapeXml(formatCurrency(grandAddedValue))}</Data></Cell>
      <Cell ss:MergeAcross="2" ss:StyleID="SummaryBold"><Data ss:Type="String">Amount Left: ${escapeXml(formatCurrency(grandLeftValue))}</Data></Cell>
    </Row>`
    : '';

  const xml = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Title">
   <Font ss:Bold="1" ss:Size="13" ss:Color="#111827"/>
  </Style>
  <Style ss:ID="Header">
   <Font ss:Bold="1" ss:Size="10" ss:Color="#111827"/>
   <Alignment ss:Horizontal="Left" ss:Vertical="Center"/>
   <Interior ss:Color="#F3F4F6" ss:Pattern="Solid"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#374151"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#374151"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#374151"/>
    <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#374151"/>
   </Borders>
  </Style>
  <Style ss:ID="HeaderDate">
   <Font ss:Bold="1" ss:Size="10" ss:Color="#111827"/>
   <Alignment ss:Horizontal="Center" ss:Vertical="Center"/>
   <Interior ss:Color="#F3F4F6" ss:Pattern="Solid"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#374151"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#374151"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#374151"/>
    <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#374151"/>
   </Borders>
  </Style>
  <Style ss:ID="SubHeader">
   <Font ss:Bold="1" ss:Size="9" ss:Color="#1F2937"/>
   <Alignment ss:Horizontal="Center" ss:Vertical="Center"/>
   <Interior ss:Color="#F9FAFB" ss:Pattern="Solid"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#374151"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#9CA3AF"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#9CA3AF"/>
    <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#374151"/>
   </Borders>
  </Style>
  <Style ss:ID="SubHeaderDate">
   <Interior ss:Color="#F9FAFB" ss:Pattern="Solid"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#374151"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#374151"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#374151"/>
    <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#374151"/>
   </Borders>
  </Style>
  <Style ss:ID="ItemCell">
   <Font ss:Bold="1" ss:Size="10" ss:Color="#111827"/>
   <Alignment ss:Horizontal="Left" ss:Vertical="Center"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#9CA3AF"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#374151"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#9CA3AF"/>
   </Borders>
  </Style>
  <Style ss:ID="QtyCell">
   <Font ss:Size="10" ss:Color="#111827"/>
   <Alignment ss:Horizontal="Left" ss:Vertical="Center"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#9CA3AF"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#9CA3AF"/>
   </Borders>
  </Style>
  <Style ss:ID="DateCell">
   <Font ss:Size="10" ss:Color="#111827"/>
   <Alignment ss:Horizontal="Center" ss:Vertical="Center"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#9CA3AF"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#374151"/>
   </Borders>
  </Style>
  <Style ss:ID="DayCell">
   <Font ss:Size="10" ss:Color="#111827"/>
   <Alignment ss:Horizontal="Center" ss:Vertical="Center"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#9CA3AF"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#9CA3AF"/>
   </Borders>
  </Style>
  <Style ss:ID="DayCellUsed">
   <Font ss:Bold="1" ss:Size="10" ss:Color="#9F1215"/>
   <Alignment ss:Horizontal="Center" ss:Vertical="Center"/>
   <Interior ss:Color="#FFE4E6" ss:Pattern="Solid"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#9CA3AF"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#9CA3AF"/>
   </Borders>
  </Style>
  <Style ss:ID="SummaryTitle">
   <Font ss:Bold="1" ss:Size="11" ss:Color="#111827"/>
  </Style>
  <Style ss:ID="CategoryBand">
   <Font ss:Bold="1" ss:Size="9" ss:Color="#1E293B"/>
   <Alignment ss:Horizontal="Left" ss:Vertical="Center"/>
   <Interior ss:Color="#E2E8F0" ss:Pattern="Solid"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#475569"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#374151"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#374151"/>
   </Borders>
  </Style>
  <Style ss:ID="SummaryCell">
   <Font ss:Size="9" ss:Color="#374151"/>
   <Alignment ss:Horizontal="Left" ss:Vertical="Center"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#D1D5DB"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#D1D5DB"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#D1D5DB"/>
    <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#D1D5DB"/>
   </Borders>
  </Style>
  <Style ss:ID="SummaryBold">
   <Font ss:Bold="1" ss:Size="9" ss:Color="#111827"/>
   <Alignment ss:Horizontal="Left" ss:Vertical="Center"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#D1D5DB"/>
    <Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#D1D5DB"/>
    <Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#D1D5DB"/>
    <Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#D1D5DB"/>
   </Borders>
  </Style>
 </Styles>
 <Worksheet ss:Name="${escapeXml(monthLabel)}">
  <Table ss:ExpandedColumnCount="${totalCols}">
   <Column ss:Width="135"/>
   <Column ss:Width="90"/>
   <Column ss:Width="72"/>
   ${dayColumnsXml}
   <Row ss:Height="24">
    <Cell ss:MergeAcross="${totalCols - 1}" ss:StyleID="Title"><Data ss:Type="String">${escapeXml(restaurantName)} — Stock Sheet (${escapeXml(monthLabel)})</Data></Cell>
   </Row>
   ${headerRow1}
   ${headerRow2}
   ${bodyRowsXml}
   <Row ss:Height="16"/>
   <Row ss:Height="22">
    <Cell ss:MergeAcross="8" ss:StyleID="SummaryTitle"><Data ss:Type="String">Balance Summary</Data></Cell>
   </Row>
   ${summaryRowsXml}
   ${grandTotalRowXml}
  </Table>
 </Worksheet>
</Workbook>`;

  const blob = new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `stock-sheet-${monthKey}.xls`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Renders the full ruled register Stock Sheet + Balance Summary below onto a high-DPI PNG Blob.
 */
export async function renderStockSheetPngBlob(options: {
  monthKey: string;
  daysInMonth: number;
  rows: IStockSheetRow[];
  restaurantName: string;
}): Promise<Blob> {
  const { monthKey, daysInMonth, rows, restaurantName } = options;
  const monthLabel = formatMonthLabel(monthKey);

  const padding = 28;
  const titleHeight = 46;
  const itemColW = 160;
  const qtyColW = 105;
  const dateColW = 86;
  const dayColW = 34;
  const tableW = itemColW + qtyColW + dateColW + daysInMonth * dayColW;

  const groupedRows = groupItemsByCategory(rows);
  const showCategoryBands =
    groupedRows.length > 1 || (groupedRows.length === 1 && groupedRows[0].category !== 'Other');

  const headerRow1H = 30;
  const headerRow2H = 26;
  const rowH = 32;
  const catBandH = 24;
  const bodyContentH =
    rows.length === 0
      ? rowH
      : rows.length * rowH + (showCategoryBands ? groupedRows.length * catBandH : 0);
  const tableH = headerRow1H + headerRow2H + bodyContentH;

  const itemSummaries = computeItemHealthSummaries(rows, monthKey);
  const hasPricedSummary = itemSummaries.some((s) => s.remainingStockValue !== null);
  const summaryHeaderH = 34;
  const summaryRowH = 24;
  const summaryBlockH =
    rows.length > 0
      ? 22 + summaryHeaderH + (rows.length + (hasPricedSummary ? 1 : 0)) * summaryRowH + 8
      : 0;

  const totalW = padding * 2 + tableW;
  const totalH = padding * 2 + titleHeight + tableH + summaryBlockH;

  const scale = 2;
  const canvas = document.createElement('canvas');
  canvas.width = totalW * scale;
  canvas.height = totalH * scale;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize image canvas');
  }
  ctx.scale(scale, scale);

  // Warm crisp paper background
  ctx.fillStyle = '#FFFDF9';
  ctx.fillRect(0, 0, totalW, totalH);

  // Header Title
  ctx.fillStyle = '#111827';
  ctx.font = '700 18px Inter, system-ui, -apple-system, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${restaurantName} — Stock Sheet`, padding, padding + 14);

  ctx.fillStyle = '#4B5563';
  ctx.font = '600 12px Inter, system-ui, -apple-system, sans-serif';
  ctx.fillText(monthLabel, padding, padding + 32);

  const tableX = padding;
  const tableY = padding + titleHeight;

  // Header background
  ctx.fillStyle = '#F3F4F6';
  ctx.fillRect(tableX, tableY, tableW, headerRow1H + headerRow2H);

  // Ruled header borders
  ctx.strokeStyle = '#374151';
  ctx.lineWidth = 1.25;
  ctx.strokeRect(tableX, tableY, tableW, tableH);

  const xQty = tableX + itemColW;
  const xDate = xQty + qtyColW;
  const xDaysStart = xDate + dateColW;

  // Vertical lines for fixed columns
  ctx.beginPath();
  ctx.moveTo(xQty, tableY);
  ctx.lineTo(xQty, tableY + tableH);
  ctx.moveTo(xDate, tableY);
  ctx.lineTo(xDate, tableY + tableH);
  ctx.moveTo(xDaysStart, tableY + headerRow1H);
  ctx.lineTo(xDaysStart, tableY + tableH);
  ctx.stroke();

  // Horizontal line separating Header Row 1 & Row 2 across Date + Days
  ctx.beginPath();
  ctx.moveTo(xDate, tableY + headerRow1H);
  ctx.lineTo(tableX + tableW, tableY + headerRow1H);
  // Bottom of header
  ctx.moveTo(tableX, tableY + headerRow1H + headerRow2H);
  ctx.lineTo(tableX + tableW, tableY + headerRow1H + headerRow2H);
  ctx.stroke();

  // Header Text
  ctx.fillStyle = '#111827';
  ctx.font = '700 12px Inter, system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('ITEM', tableX + 10, tableY + (headerRow1H + headerRow2H) / 2);
  ctx.fillText('QUANTITY', xQty + 10, tableY + (headerRow1H + headerRow2H) / 2);

  ctx.textAlign = 'center';
  ctx.fillText('Date', xDate + (dateColW + daysInMonth * dayColW) / 2, tableY + headerRow1H / 2);

  // Day numbers 1..daysInMonth
  ctx.font = '700 11px Inter, system-ui, -apple-system, sans-serif';
  for (let d = 1; d <= daysInMonth; d++) {
    const cx = xDaysStart + (d - 1) * dayColW;
    ctx.strokeStyle = '#9CA3AF';
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(cx + dayColW, tableY + headerRow1H);
    ctx.lineTo(cx + dayColW, tableY + tableH);
    ctx.stroke();

    ctx.fillStyle = '#1F2937';
    ctx.fillText(String(d), cx + dayColW / 2, tableY + headerRow1H + headerRow2H / 2);
  }

  // Body rows (grouped cleanly by category tag)
  const bodyStartY = tableY + headerRow1H + headerRow2H;
  if (rows.length === 0) {
    ctx.fillStyle = '#6B7280';
    ctx.font = '500 12px Inter, system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('No stock entries for this month.', tableX + 12, bodyStartY + rowH / 2);
  } else {
    let cursorY = bodyStartY;
    let zebraIdx = 0;

    groupedRows.forEach((group) => {
      if (showCategoryBands) {
        ctx.fillStyle = '#E2E8F0';
        ctx.fillRect(tableX + 1, cursorY, tableW - 2, catBandH);
        ctx.strokeStyle = '#475569';
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(tableX, cursorY + catBandH);
        ctx.lineTo(tableX + tableW, cursorY + catBandH);
        ctx.stroke();

        ctx.fillStyle = '#1E293B';
        ctx.font = '700 11px Inter, system-ui, -apple-system, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(
          `${group.category.toUpperCase()} (${group.items.length})`,
          tableX + 10,
          cursorY + catBandH / 2
        );
        cursorY += catBandH;
      }

      group.items.forEach((row) => {
        const ry = cursorY;
        if (zebraIdx % 2 === 1) {
          ctx.fillStyle = '#FAF8F5';
          ctx.fillRect(tableX + 1, ry, tableW - 2, rowH);
        }
        zebraIdx += 1;

        // Row ruled bottom border
        ctx.strokeStyle = '#9CA3AF';
        ctx.lineWidth = 0.75;
        ctx.beginPath();
        ctx.moveTo(tableX, ry + rowH);
        ctx.lineTo(tableX + tableW, ry + rowH);
        ctx.stroke();

        ctx.fillStyle = '#111827';
        ctx.font = '600 12px Inter, system-ui, -apple-system, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(row.itemName.slice(0, 22), tableX + 10, ry + rowH / 2);

        ctx.font = '500 12px Inter, system-ui, -apple-system, sans-serif';
        ctx.fillText(
          formatQuantityWithUnit(row.openingQuantity, row.unit).slice(0, 14),
          xQty + 10,
          ry + rowH / 2
        );

        ctx.textAlign = 'center';
        ctx.fillText(formatReceiptDate(row.receivedDate), xDate + dateColW / 2, ry + rowH / 2);

        for (let d = 1; d <= daysInMonth; d++) {
          const display = getDayCellDisplay(row, d);
          if (display) {
            const cx = xDaysStart + (d - 1) * dayColW;
            const isUsed = display !== '-';
            if (isUsed) {
              ctx.fillStyle = '#FFE4E6';
              ctx.fillRect(cx + 2, ry + 2, dayColW - 4, rowH - 4);
              ctx.strokeStyle = '#FDA4AF';
              ctx.lineWidth = 0.75;
              ctx.strokeRect(cx + 2, ry + 2, dayColW - 4, rowH - 4);
            }
            ctx.fillStyle = isUsed ? '#9F1215' : '#6B7280';
            ctx.font = isUsed ? '700 12px Inter, sans-serif' : '500 12px Inter, sans-serif';
            ctx.fillText(display, cx + dayColW / 2, ry + rowH / 2);
          }
        }

        cursorY += rowH;
      });
    });
  }

  // Balance Summary below table
  if (rows.length > 0) {
    const sumY = tableY + tableH + 22;
    ctx.fillStyle = '#111827';
    ctx.font = '700 13px Inter, system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('Balance Summary', tableX, sumY + 14);

    rows.forEach((row, idx) => {
      const sy = sumY + summaryHeaderH + idx * summaryRowH;
      const { totalUsed, balance } = calculateRowUsageAndBalance(row);
      const rate =
        row.unitPrice !== undefined && row.unitPrice !== null ? Number(row.unitPrice) : null;
      const leftVal = rate !== null ? roundCurrency(balance * rate) : null;
      const rateSuffix = rate !== null ? ` @ ${formatUnitRate(rate, row.unit)}` : '';
      const valSuffix = leftVal !== null ? ` (${formatCurrency(leftVal)})` : '';
      const logSuffix =
        row.deliveries && row.deliveries.length > 1
          ? `  [${row.deliveries.map((d) => `${formatReceiptDate(d.receivedDate)}: +${d.quantity}`).join(', ')}]`
          : '';
      const line = `${row.itemName} (${formatReceiptDate(row.receivedDate)}): Received ${formatQuantityWithUnit(
        row.openingQuantity,
        row.unit
      )}${rateSuffix}  |  Used ${formatQuantityWithUnit(totalUsed, row.unit)}  |  Balance: ${formatQuantityWithUnit(
        balance,
        row.unit
      )}${valSuffix}${logSuffix}`;

      ctx.fillStyle = '#374151';
      ctx.font = '500 11px Inter, system-ui, -apple-system, sans-serif';
      ctx.fillText(line, tableX + 4, sy + summaryRowH / 2);
    });

    if (hasPricedSummary) {
      const totalLeft = roundCurrency(
        itemSummaries.reduce((acc, s) => acc + (s.remainingStockValue ?? 0), 0)
      );
      const gy = sumY + summaryHeaderH + rows.length * summaryRowH;
      ctx.fillStyle = '#111827';
      ctx.font = '700 12px Inter, system-ui, -apple-system, sans-serif';
      ctx.fillText(`Grand Total Left in Inventory: ${formatCurrency(totalLeft)}`, tableX + 4, gy + summaryRowH / 2);
    }
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('Failed to generate PNG image'));
        return;
      }
      resolve(blob);
    }, 'image/png');
  });
}

export async function downloadStockSheetImage(options: {
  monthKey: string;
  daysInMonth: number;
  rows: IStockSheetRow[];
  restaurantName: string;
}) {
  const blob = await renderStockSheetPngBlob(options);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `stock-sheet-${options.monthKey}.png`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Builds a clean text summary + attempts native file share (PNG image), falling back to clipboard/download.
 */
export async function shareStockSheet(options: {
  monthKey: string;
  daysInMonth: number;
  rows: IStockSheetRow[];
  restaurantName: string;
}): Promise<'shared' | 'copied'> {
  const { monthKey, rows, restaurantName } = options;
  const monthLabel = formatMonthLabel(monthKey);

  const groupedSummary = groupItemsByCategory(rows);
  let shareGrandLeft = 0;
  let shareHasPriced = false;
  const summaryLines = groupedSummary.flatMap((group) => [
    `\n[${group.category}]`,
    ...group.items.map((row) => {
      const { totalUsed, balance } = calculateRowUsageAndBalance(row);
      const rate =
        row.unitPrice !== undefined && row.unitPrice !== null ? Number(row.unitPrice) : null;
      const leftVal = rate !== null ? roundCurrency(balance * rate) : null;
      if (leftVal !== null) {
        shareHasPriced = true;
        shareGrandLeft += leftVal;
      }
      const valSuffix = leftVal !== null ? ` (${formatCurrency(leftVal)})` : '';
      return `• ${row.itemName} (${formatReceiptDate(row.receivedDate)}): ${formatQuantityWithUnit(
        row.openingQuantity,
        row.unit
      )} − Used ${formatQuantityWithUnit(totalUsed, row.unit)} = Balance ${formatQuantityWithUnit(
        balance,
        row.unit
      )}${valSuffix}`;
    }),
  ]);
  if (shareHasPriced) {
    summaryLines.push(`\nGrand Total Left in Inventory: ${formatCurrency(shareGrandLeft)}`);
  }

  const text = `${restaurantName} — Stock Sheet (${monthLabel})\n${summaryLines.join('\n')}`;
  const blob = await renderStockSheetPngBlob(options);
  const file = new File([blob], `stock-sheet-${monthKey}.png`, { type: 'image/png' });

  if (typeof navigator !== 'undefined' && 'share' in navigator) {
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: `${restaurantName} Stock Sheet (${monthLabel})`,
          text,
          files: [file],
        });
        return 'shared';
      }
      await navigator.share({
        title: `${restaurantName} Stock Sheet (${monthLabel})`,
        text,
      });
      return 'shared';
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw err;
      }
    }
  }

  // Fallback: copy summary text & download PNG
  if (typeof navigator !== 'undefined' && navigator.clipboard) {
    await navigator.clipboard.writeText(text);
  }
  await downloadStockSheetImage(options);
  return 'copied';
}
