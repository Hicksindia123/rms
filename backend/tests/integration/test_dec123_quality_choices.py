"""DEC-123: the GS form offers the qualities of the product type; labels come from the database."""

from __future__ import annotations

from sqlalchemy import text

from tests.integration.conftest import as_admin
from tests.integration.test_dec121_online_returns import (  # noqa: F401 - fixtures
    Flow,
    client,
    flow,
    product,
    storage,
    team,
)

CONFIG = "/api/v1/ecommerce-returns/form-config"
OURS = [("GOOD", "Good"), ("DAMAGED", "Damage"), ("WRONG_PRODUCT", "Wrong Product")]
DIFFERENT = [("OTHER_BRAND", "Other Brand"), ("WRONG_PRODUCT", "Different Product")]


async def test_choices_by_product_type(flow: Flow) -> None:  # noqa: F811
    cfg = await flow.get(flow.team.gate, CONFIG)
    got = {k: [(o["code"], o["label"]) for o in v] for k, v in cfg["quality_choices"].items()}
    assert got == {"ours": OURS, "different": DIFFERENT}
    ours = await flow.entry({"GOOD": 1, "WRONG_PRODUCT": 1}, found="NEB-222 instead of NEB-210")
    different = await flow.entry({"WRONG_PRODUCT": 1}, ours=False)
    labels = {
        q["quality_label"]
        for r in (ours, different)
        for i in (await flow.get(flow.team.gate, f"/api/v1/ecommerce-returns/{r['id']}"))["items"]
        for q in i["qualities"]
    }
    assert labels == {"Good", "Wrong Product", "Different Product"}
    day = await flow.get(flow.team.gate)
    assert [o["label"] for o in day["quality_choices"]["different"]] == [x for _, x in DIFFERENT]


async def test_a_choice_switched_off_is_not_offered(flow: Flow) -> None:  # noqa: F811
    as_admin(flow.conn).execute(
        text(
            "update public.option_items i set is_active = false from public.option_sets s "
            "where s.id = i.option_set_id and s.code = 'ECOM_QUALITY_DIFFERENT' "
            "and i.code = 'OTHER_BRAND'"
        )
    )
    cfg = await flow.get(flow.team.gate, CONFIG)
    assert [o["code"] for o in cfg["quality_choices"]["different"]] == ["WRONG_PRODUCT"]
