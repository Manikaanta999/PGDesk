/** Convert the rent ledger's whole-rupee balance to gateway paise exactly. */
export function rentRupeesToGatewayPaise(rupees: number): number {
  if (!Number.isSafeInteger(rupees) || rupees <= 0) {
    throw new RangeError('Rent amount must be a positive safe whole-rupee integer.');
  }
  const paise = rupees * 100;
  if (!Number.isSafeInteger(paise)) {
    throw new RangeError('Rent amount exceeds the safe gateway paise range.');
  }
  return paise;
}

/** Reject provider amounts the whole-rupee rent ledger cannot represent exactly. */
export function gatewayPaiseToRentRupees(paise: number): number {
  if (!Number.isSafeInteger(paise) || paise <= 0 || paise % 100 !== 0) {
    throw new RangeError('Gateway amount cannot be represented as whole rupees.');
  }
  return paise / 100;
}
