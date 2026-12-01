"""Generate PDF test fixtures with ReportLab. All identities and amounts are invented."""
from pathlib import Path
from reportlab.pdfgen import canvas

output = Path("tests/fixtures/round4")
output.mkdir(parents=True, exist_ok=True)


def pdf(name):
    document = canvas.Canvas(str(output / name), pagesize=(780, 660), invariant=True, pageCompression=True)
    document.setTitle("Aurum synthetic fixture")
    return document


def fields(document, lines):
    document.setFont("Helvetica", 10)
    for number, line in enumerate(lines):
        document.drawString(30, 620-number*20, line)


def table(document, headers, rows, positions, start=475):
    document.setFont("Helvetica", 9)
    for y, row in enumerate([headers, *rows]):
        for x, value in zip(positions, row):
            if value:
                document.drawString(x, start-y*22, value)


def bank(name, issuer, closing, balance):
    document = pdf(name)
    fields(document, [f"{issuer} Statement of Account", "Synthetic test data", "Account ID: overseas",
                       "Currency: SGD", "Statement Period: 01 Nov 2026 to 30 Nov 2026", "Balance Brought Forward: 1,200.00"])
    headers = ["Transaction Date", "Posting Date", "Value Date", "Transaction Reference",
               "Description", "Withdrawal", "Deposit", "Balance"]
    positions = [30, 126, 214, 304, 420, 573, 648, 710]
    rows = [
        ["30 Oct 2026", "02 Nov 2026", "02 Nov 2026", "SYN-PUR-1", "CARD PURCHASE Depot", "12.43", "", "1,187.57"],
        ["30 Oct 2026", "02 Nov 2026", "02 Nov 2026", "SYN-PUR-2", "CARD PURCHASE Depot", "12.43", "", "1,175.14"],
        ["03 Nov 2026", "03 Nov 2026", "", "SYN-SMRT-7", "SALARY Synthetic", "", "374.21", "1,549.35"],
    ]
    table(document, headers, rows, positions)
    document.drawString(30, 60, "Page 1 of 2")
    document.showPage()
    fields(document, [f"{issuer} Statement of Account", "Synthetic test data"])
    table(document, headers, [["27 Nov 2026", "27 Nov 2026", "", "SYN-INT-01", "INTEREST", "", "2.19", balance]], positions)
    document.drawString(30, 400, f"Balance Carried Forward: {closing}")
    document.drawString(30, 60, "Page 2 of 2")
    document.save()


bank("posb-monthly.pdf", "POSB", "1,551.54", "1,551.54")
bank("dbs-difference.pdf", "DBS", "1,551.55", "1,551.53")
document = pdf("ocbc-wealth.pdf")
fields(document, ["OCBC Wealth Report", "Synthetic test data", "Report Date: 27 Nov 2026"])
table(document, ["Account ID","Product","Currency","Reported Balance"], [
    ["everyday","Savings","SGD","820.11"],["reserve","Time Deposit","SGD","8,522.34"],
    ["broker-test","Investments","USD","190.02"],
], [30,180,342,510])
document.drawString(30, 350, "End of Wealth Report")
document.save()

document = pdf("smrt-payslip.pdf")
fields(document, ["SMRT Payslip", "Synthetic test data", "Payroll ID: SYN-SLIP-7", "Account ID: overseas",
                  "Currency: SGD", "Paid On: 03 Nov 2026", "Bank Reference: SYN-SMRT-7"])
table(document, ["Description","Work Month","Hours","Multiplier","Rate","Amount"], [
    ["Basic Pay","2026-10","","","","300.00"],
    ["Overtime","2026-08","3.25","1.5","10.00","48.75"],
    ["Salary Arrears","2026-09","","","","43.46"],
    ["Deduction","2026-10","","","","18.00"],
], [30,208,324,410,520,640], 455)
for y,label in [(320,"Gross Pay: 392.21"),(300,"Deductions: 18.00"),(280,"Net Pay: 374.21")]:
    document.drawString(30,y,label)
document.save()
