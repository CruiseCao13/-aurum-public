"""Make synthetic brokerage statement PDF fixtures for parser regression."""
from pathlib import Path
from reportlab.pdfgen import canvas

root = Path("tests/fixtures/round8")
root.mkdir(parents=True, exist_ok=True)

def statement(broker, headers, fills, positions):
    pdf = canvas.Canvas(str(root / (broker.lower() + "-sample.pdf")), pagesize=(840, 630), invariant=True)
    pdf.setTitle("Aurum synthetic statement")
    pdf.setFont("Helvetica", 10)
    for index, text in enumerate([f"{'Tiger Brokers' if broker == 'Tiger' else broker} Monthly Statement",
                                 "Synthetic QA fixture", "Account ID: paper-demo", "Time Zone: America/New_York",
                                 "Statement Period: 01 Nov 2026 to 27 Nov 2026"]):
        pdf.drawString(24, 600-index*24, text)

    def table(headers, rows, x, y):
        for i, row in enumerate([headers, *rows]):
            for column, text in enumerate(row):
                pdf.drawString(x[column], y-i*23, text)

    table(headers, fills, [24, 205, 300, 380, 460, 530, 650, 720], 460)
    pdf.drawString(24, 350, "Holdings")
    table(["Symbol", "Currency", "Opening Quantity", "Closing Quantity", "Market Value"],
          positions, [24, 175, 315, 475, 650], 315)
    pdf.drawString(24, 60, "End of Statement")
    pdf.save()

statement("Tiger", ["Trade Date","Symbol","Side","Quantity","Price","Fees","Currency","Trade ID"], [
    ["2026-11-02 09:31:02-05:00","US.TEST","BUY","10","100.00","2.00","USD","T-QA-001"],
    ["2026-11-12 10:15:07-05:00","US.TEST","SELL","4","125.00","1.00","USD","T-QA-002"],
], [["US.TEST","USD","0","6","810.00"]])
statement("Moomoo", ["Transaction Date","Stock Code","Direction","Quantity","Trade Price","Commission","Currency","Deal ID"], [
    ["2026-11-05 12:30:09-05:00","US.QA","BUY","2","20.00","1.00","USD","M-QA-001"],
], [["US.QA","USD","0","2","45.00"]])
