/** Said wherever one stands that whoever looks after it put in force alone. */
export const CONFIRMED = '由负责人本人确认，没有第二个人检查过。'
export const TAKEN_OVER = '同事提出，由负责人确认，没有经过独立检查。'
export const confirmedAs = (own: boolean): string => (own ? CONFIRMED : TAKEN_OVER)
