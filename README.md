# Daily Sales Summary - Srinagar HQ

Drop the day's CombinedSalesData file to get the team message, distributor summary, salesman targets and a day-by-day record. Everything runs in the browser; files are never uploaded.

## YTD comparisons

The **YTD Compare** tab compares 2027 daily exports with the comparable dates in the bundled `CombinedSalesData_2026_Jan-Nov_Consolidated.xlsx` workbook. The 2026 baseline loads automatically, and the dashboard layout is visible before 2027 data is uploaded. Add each 2027 daily workbook from the tab; days are merged by bill date, so reprocessing a date replaces that date instead of double-counting it. The comparison includes CLP sales by distributor and total, cumulative YTD trend, TLSD, ECO, bill cut, and the 20 largest brand gains and declines by CLP with distributor breakdowns. The TLSD/ECO/bill-cut panel also includes the exact brand filter `TLsd eco billcut` (case-insensitive).

The **Retail Target vs Achievement** page loads the saved retailer roster and targets from `program-retail.xlsx` (with a JSON copy for fast loading). Upload an Excel or CSV achievement report with `DB Name`, `Retailer Name`, and `ACH` columns to refresh achievement values; the fixed retailer roster and targets stay unchanged. The latest achievement report is saved in the current browser and will be restored on the next visit from that browser. It is not shared across browsers or devices. The achievement KPI counts retailer accounts at 100% or above target and reports them as a share of all retailers.

The 2026 workbook and all 2027 daily data stay in this browser's local storage and are not sent to the repository or cloud storage. If you use another browser/device or clear site data, re-upload the 2026 baseline and the 2027 daily workbooks. The supplied 2026 data ends on 28 November, so comparisons beyond that date are limited to the last comparable date until the missing 2026 data is added.
