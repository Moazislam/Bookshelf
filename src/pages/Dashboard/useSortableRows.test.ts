import { expect, it } from "vitest";
import { dropIndex } from "./useSortableRows";

// The third row is twice as tall, like a book with a long title.
const rows = [
  { top: 0, height: 60 },
  { top: 60, height: 60 },
  { top: 120, height: 120 },
  { top: 240, height: 60 },
];

it("passes a neighbour once the dragged row covers half of it", () => {
  expect(dropIndex(rows, 0, 0)).toBe(0);
  expect(dropIndex(rows, 0, 29)).toBe(0);
  expect(dropIndex(rows, 0, 31)).toBe(1);
  expect(dropIndex(rows, 0, 119)).toBe(1);
  expect(dropIndex(rows, 0, 121)).toBe(2);
  expect(dropIndex(rows, 0, 240)).toBe(3);
  expect(dropIndex(rows, 3, -59)).toBe(3);
  expect(dropIndex(rows, 3, -61)).toBe(2);
  expect(dropIndex(rows, 3, -240)).toBe(0);
});
