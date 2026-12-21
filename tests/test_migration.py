import json

import yaml

from app.models import State
from app.store import Store
from app.yamlio import export_site, import_site


def _v1_state(eth1_mode="uplink", override=None):
    dev = {"site_id": "s1", "name": "AP 1"}
    if override:
        dev["overrides"] = {"eth1": {"mode": override}}
    return {
        "version": 1,
        "sites": [{"id": "s1", "name": "Zuhause", "device_password": "geheim12345",
                   "hive": {"name": "hive1", "password": "hivepasswort1"},
                   "defaults": {"eth1": {"mode": eth1_mode, "vlan": None, "allowed_vlans": "all"}}}],
        "devices": [dev],
    }


def test_v1_uplink_default_becomes_access():
    st = State.model_validate(_v1_state("uplink"))
    assert st.version == 2
    assert st.sites[0].defaults.eth1.mode == "access"


def test_v1_other_defaults_and_overrides_kept():
    st = State.model_validate(_v1_state("trunk", override="uplink"))
    assert st.sites[0].defaults.eth1.mode == "trunk"
    assert st.devices[0].overrides.eth1.mode == "uplink"


def test_v2_uplink_is_respected():
    raw = _v1_state("uplink")
    raw["version"] = 2
    assert State.model_validate(raw).sites[0].defaults.eth1.mode == "uplink"


def test_store_writes_migrated_state(tmp_path):
    (tmp_path / "state.json").write_text(json.dumps(_v1_state("uplink")), "utf-8")
    Store(tmp_path)
    saved = json.loads((tmp_path / "state.json").read_text("utf-8"))
    assert saved["version"] == 2
    assert saved["sites"][0]["defaults"]["eth1"]["mode"] == "access"


def test_mesh_24ghz_yaml_roundtrip_and_old_files():
    st = State.model_validate(_v1_state("access"))
    site, dev = st.sites[0], st.devices[0]
    assert site.hive.mesh_24ghz is False         # state.json from before 1.2.0
    site.hive.mesh_24ghz = True
    dev.overrides.wifi0_mode = "access"
    doc = yaml.safe_load(export_site(site, st.devices))
    res = import_site(yaml.safe_dump(doc))
    assert res.site.hive.mesh_24ghz is True and res.devices[0].overrides.wifi0_mode == "access"
    del doc["system"]["hive"]["mesh_24ghz"]
    assert import_site(yaml.safe_dump(doc)).site.hive.mesh_24ghz is False


def test_yaml_v1_import_migrates_and_v2_roundtrip():
    st = State.model_validate(_v1_state("access"))
    site = st.sites[0]
    site.defaults.eth1.mode = "uplink"
    doc = yaml.safe_load(export_site(site, st.devices))
    assert doc["version"] == 2
    assert import_site(yaml.safe_dump(doc)).site.defaults.eth1.mode == "uplink"
    doc["version"] = 1
    res = import_site(yaml.safe_dump(doc))
    assert res.site.defaults.eth1.mode == "access"
    assert any("ETH1" in w for w in res.warnings)
