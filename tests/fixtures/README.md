# Demo fixtures

Synthetic data for the PRD section 9 demo (`tests/e2e/specs/demo.spec.ts`).
Generated from a fixed seed; no real records.

- `products.csv`: 8 products (`product_id`, `product_name`, `category`, `unit_price`).
- `sales.csv`: 50 orders from January to March 2026 (`order_id`, `sold_on`,
  `region`, `product_id`, `qty`, `amount`) with known problems: 2 rows that
  repeat an earlier row exactly, 2 orders without `amount`, 1 without `region`.

After removing the duplicates and the orders without an amount and joining
the products on `product_id`, 46 rows remain. Monthly totals of `amount`:
2026-01 603,000; 2026-02 546,800; 2026-03 621,100 (1,770,900 in all).
