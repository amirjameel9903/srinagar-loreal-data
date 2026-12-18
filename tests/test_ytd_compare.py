import importlib
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

from openpyxl import Workbook


ROOT = Path(__file__).resolve().parents[1]


class YtdCompareTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.modules_dir = tempfile.TemporaryDirectory()
        modules_path = Path(cls.modules_dir.name)
        for source in (ROOT / "py").glob("*.py.txt"):
            shutil.copyfile(source, modules_path / source.name.removesuffix(".txt"))
        sys.path.insert(0, str(modules_path))
        cls.web_api = importlib.import_module("web_api")

    @classmethod
    def tearDownClass(cls):
        sys.path.remove(str(Path(cls.modules_dir.name)))
        cls.modules_dir.cleanup()
        for name in ("web_api", "sales_core", "brands", "summary_tab", "xlsx_tab"):
            sys.modules.pop(name, None)

    def test_streams_valid_tabs_and_calculates_sales_activity_and_brand_filter(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "sales.xlsx"
            wb = Workbook()
            ws = wb.active
            ws.title = "ALPHA"
            ws.append([
                "Partner Account", "Date ", "Purchase Point", "Purchase Point Code",
                "PSR Name", "Channel", "CLP", "Brand",
            ])
            ws.append(["ALPHA", "2026-01-02", "Shop 1", "001", "Rep A", "General Trade-Retail", 50, "TLsd eco billcut"])
            ws.append(["ALPHA", "2026-01-02", "Shop 2", "002", "Rep A", "General Trade-Retail", 75, "TLsd eco billcut"])
            ws.append(["ALPHA", "2026-01-02", "Shop 3", "003", "Rep B", "General Trade-Wholesale", 100, "Garnier"])
            ws.append(["ALPHA", "2026-01-02", "Sub DB", "004", "Rep C", "Super Stockist", 60, "Garnier"])
            ws.append(["ALPHA", "2026-01-02", "Shop 4", "005", "Rep C", "General Trade-Selective", 40, "Garnier"])
            summary = wb.create_sheet("Summary")
            summary.append(["Not a source tab"])
            wb.save(path)

            result = self.web_api.ytd_daily(str(path), {"bill_min": 2, "selective": False, "ss": True})

        self.assertEqual(result["min_date"], "2026-01-02")
        self.assertEqual(result["max_date"], "2026-01-02")
        self.assertEqual(result["partners"], ["ALPHA"])
        self.assertEqual(result["records"], 4)
        day = result["days"]["2026-01-02"]["ALPHA"]
        self.assertEqual(day["sales"], 285)
        self.assertEqual(day["tlsd"], 3)
        self.assertEqual(day["outlets"], ["Shop 1", "Shop 2", "Shop 3"])
        self.assertEqual(day["bill"], 1)
        self.assertEqual(day["brands"], {"TLsd eco billcut": 125, "Garnier": 100})
        self.assertEqual(day["focus_tlsd"], 2)
        self.assertEqual(day["focus_outlets"], ["Shop 1", "Shop 2"])
        self.assertEqual(day["focus_bill"], 1)

    def test_rejects_workbooks_without_matching_sales_rows(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "empty.xlsx"
            wb = Workbook()
            wb.active.append(["Summary"])
            wb.save(path)
            with self.assertRaisesRegex(ValueError, "No matching dated"):
                self.web_api.ytd_daily(str(path))


if __name__ == "__main__":
    unittest.main()
