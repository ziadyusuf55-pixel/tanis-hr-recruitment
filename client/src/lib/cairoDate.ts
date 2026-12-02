/** Today's date in Cairo as YYYY-MM-DD — the Hub's working day, whatever the browser's own time zone is. */
export const cairoToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
