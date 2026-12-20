// Розміри поля бою.
// FIELD_SCALE < 1 — юніти й герої на екрані дрібніші, а клітинок більше:
// клітинка лишається тих самих пікселів (швидкості, дальності, спрайти не змінюються),
// росте внутрішня роздільність канвасу, який CSS вписує в той самий простір.
const FIELD_SCALE = 0.66;

export const BATTLEFIELD = {
  pixelWidth: Math.round(1200 / FIELD_SCALE),
  pixelHeight: Math.round(800 / FIELD_SCALE),
  cols: Math.round(70 / FIELD_SCALE),
  rows: Math.round(80 / FIELD_SCALE),
  skyRows: Math.round(16 / FIELD_SCALE),
};
