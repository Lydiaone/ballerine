from app.document import build_result

MRZ = {
    "found": True, "valid": True, "problem": None, "surname": "ERIKSSON", "givenNames": "ANNA MARIA",
    "birthDate": "1974-08-12", "sex": "F", "documentNumber": "L898902C3", "expiryDate": "2030-04-15",
    "issuingCountry": "UTO", "nationality": "UTO", "expired": False,
}
NO_MRZ = {"found": False, "valid": False, "problem": "No MRZ detected"}
FACE = {"faces": 1, "faceSize": 120}


def side(mrz=NO_MRZ, barcodes=(), text=()):
    return {"mrz": mrz, "barcodes": list(barcodes), "text": [{"text": t, "confidence": 0.9} for t in text]}


def results(document):
    return {check["name"]: check["result"] for check in document["checks"]}


def test_identity_comes_from_a_valid_mrz():
    front = side(MRZ, text=("PASSPORT UTOPIA", "ERIKSSON", "ANNA MARIA"))
    document = build_result({"front": front}, FACE)
    assert document["identity"]["source"] == "mrz"
    assert document["identity"]["documentNumber"] == "L898902C3"
    assert document["mrz"]["side"] == "front"
    assert results(document) == {
        "mrz-check-digits": "pass",
        "not-expired": "pass",
        "name-printed-on-document": "pass",
        "portrait-found": "pass",
    }


def test_an_id_card_with_the_name_on_the_front_and_the_mrz_on_the_back():
    front = side(text=("IDENTITY CARD", "UTOPIA", "ERIKSSON", "ANNA MARIA"))
    document = build_result({"front": front, "back": side(MRZ)}, FACE)
    assert document["identity"]["source"] == "mrz" and document["mrz"]["side"] == "back"
    assert results(document)["name-printed-on-document"] == "pass"
    assert {line["side"] for line in document["text"]} == {"front"}


MRZ_TEXT = "I<UTOD231458907<<<<<<<<<<<<<<<\n7408122F1204159UTO<<<<<<<<<<<6\nERIKSSON<<ANNA<MARIA<<<<<<<<<<"


def test_the_mrz_side_alone_cannot_confirm_the_name():
    # The reader also returns the MRZ lines as printed text, with and without their fillers.
    back = side(
        {**MRZ, "text": MRZ_TEXT},
        text=("ERIKSSON<<ANNA<MARIA<<<<<<<<<<", "ERIKSSONANNAMARIA", "UTOPIA", "IDENTITY CARD", "AUTHORITY"),
    )
    assert results(build_result({"front": back}, FACE))["name-printed-on-document"] == "fail"
    assert results(build_result({"front": side(MRZ)}, FACE))["name-printed-on-document"] == "unknown"


def test_two_sides_with_different_documents_are_flagged():
    other = {**MRZ, "documentNumber": "X1234567"}
    document = build_result({"front": side(MRZ), "back": side(other)}, FACE)
    assert results(document)["sides-belong-together"] == "fail"
    assert "sides-belong-together" not in results(build_result({"front": side(MRZ), "back": side(MRZ)}, FACE))


def test_an_invalid_mrz_gives_no_identity():
    front = side({**MRZ, "valid": False, "problem": "bad"}, text=("PASSPORT", "ERIKSSON", "ANNA"))
    document = build_result({"front": front}, FACE)
    assert document["identity"] == {"source": None}
    assert results(document)["mrz-check-digits"] == "fail"
    assert "not-expired" not in results(document)


def test_a_valid_mrz_on_the_back_wins_over_an_invalid_one_on_the_front():
    sides = {"front": side({**MRZ, "valid": False, "documentNumber": "X"}), "back": side(MRZ)}
    assert build_result(sides, FACE)["identity"]["documentNumber"] == "L898902C3"


def test_expired_and_renamed_documents_fail_their_checks():
    front = side({**MRZ, "expired": True}, text=("PASSPORT UTOPIA", "ANDERSSON", "ANNA"))
    assert results(build_result({"front": front}, {"faces": 0})) == {
        "mrz-check-digits": "pass",
        "not-expired": "fail",
        "name-printed-on-document": "fail",
        "portrait-found": "fail",
    }


def test_identity_falls_back_to_the_barcode():
    aamva = {"surname": "SAMPLE", "givenNames": "MICHAEL", "documentNumber": "T1", "country": "USA",
             "birthDate": "1986-06-06", "expiryDate": "2020-01-01", "sex": "M", "expired": True}
    back = side(barcodes=[{"format": "PDF417", "aamva": aamva, "text": None}])
    document = build_result({"front": side(), "back": back}, FACE)
    assert document["identity"]["source"] == "barcode"
    assert document["identity"]["issuingCountry"] == "USA"
    assert document["barcodes"][0]["side"] == "back"
    assert results(document) == {"not-expired": "fail", "portrait-found": "pass"}
