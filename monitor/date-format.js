export const formatPortalDate = (value, locales) => {
  if (!value) return "Not recorded";

  const calendarDate = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (calendarDate) {
    const [, year, month, day] = calendarDate;
    return new Intl.DateTimeFormat(locales, {
      dateStyle: "medium",
      timeZone: "UTC",
    }).format(new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))));
  }

  return new Intl.DateTimeFormat(locales, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
};
