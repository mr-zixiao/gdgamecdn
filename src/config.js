export const BASE_URL = "https://www.gdgame.org";

/** Global hot ranking, 30 games per page. */
export const listUrl = (page) =>
  `${BASE_URL}/allgames/?tab=all&sort=hits&p=${page}`;

/** Hidden JSON endpoint used by the detail page's own JS. */
export const reviewUrl = (id) => `${BASE_URL}/steam-review/${id}`;
