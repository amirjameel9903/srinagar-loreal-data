# Daily Sales Summary - Srinagar HQ

Drop the day's CombinedSalesData file to get the team message, distributor summary, salesman targets and a day-by-day record. Everything runs in the browser; files are never uploaded.

## YTD comparisons

The **YTD Compare** tab compares 2027 daily exports with the comparable dates in the bundled `CombinedSalesData_2026_Jan-Nov_Consolidated.xlsx` workbook. The 2026 baseline loads automatically, and the dashboard layout is visible before 2027 data is uploaded. Add each 2027 daily workbook from the tab; days are merged by bill date, so reprocessing a date replaces that date instead of double-counting it. The comparison includes CLP sales by distributor and total, cumulative YTD trend, TLSD, ECO, bill cut, and the 20 largest brand gains and declines by CLP with distributor breakdowns. The TLSD/ECO/bill-cut panel also includes the exact brand filter `TLsd eco billcut` (case-insensitive).

The **Retail Target vs Achievement** page is available from the main navigation. Upload the Excel or CSV report containing `DB Name`, `Retailer Name`, target, `ACH`, `Ach%`, and `PENDING` columns to view retailer totals separately for S.M. Sadiq & Co., Sehar Agencies, and Monaco Agencies. The achievement KPI counts retailer accounts at 100% or above target and reports them as a share of all retailers. This page processes the report locally in the browser.

The 2026 workbook and all 2027 daily data stay in this browser's local storage and are not sent to the repository or cloud storage. If you use another browser/device or clear site data, re-upload the 2026 baseline and the 2027 daily workbooks. The supplied 2026 data ends on 28 November, so comparisons beyond that date are limited to the last comparable date until the missing 2026 data is added.
