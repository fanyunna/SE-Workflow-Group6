"""讨论角色目录：把「谁是参会者」从写死的四个，改成按项目选。

原来四个角色（商业分析 / 用户体验 / 技术挑刺 / 架构与方案）是常量，
散落在 `idea_to_spec` 的十几处判断里。问题是角色即视角：换一个角色，
讨论出来的东西就换一套；而「该有谁来吵」本来就该由项目决定——
做一个校园小程序，测试和运维可能比商业分析更有话说。

这一层只做三件事：给出可选清单、把 key/中文名归一、给出兜底默认值。
真正的发言立场提示词（stance）也放在这里，因为立场是角色的定义，
不是讨论流程的实现细节——两处各写一份，改一处必然漏另一处。
"""

from typing import Any, Dict, Iterable, List, Sequence

# 参会人数上下限。
# 下限 2：一个人不构成讨论，只能是独白；判「谁还没表态」也没意义。
# 上限 6：每多一个角色，独立发言、互评、重新表态各多一次模型调用（3 次/角色），
# 而第 5、6 个角色说的往往是前四个已经覆盖的视角——成本线性涨，信息边际递减。
MIN_ROLES = 2
MAX_ROLES = 6

# 角色目录。key 是落盘用的稳定标识，name 是显示名与讨论记录里的 speaker。
# stance 只约束视角、不提供事实：它决定这个角色「往哪儿看」，不告诉它「看到什么」。
ROLE_CATALOG: tuple = (
    {
        "key": "analyst",
        "name": "需求分析师",
        "short": "需求",
        "group": "需求侧",
        "desc": "用户到底要完成哪件事、什么时候算做完",
        "stance": "你的角色是需求分析师：只关心用户要完成的是哪件事、在什么场景下发生、什么算做完。"
                  "凡是需求里没说清的主体、触发条件、完成标准，都要指名问出来，不许自己补全。",
    },
    {
        "key": "ux",
        "name": "用户体验",
        "short": "体验",
        "group": "需求侧",
        "desc": "主流程几步、第一次用会不会卡住",
        "stance": "你的角色是用户体验：只关心主流程步数、首次使用门槛、界面反馈与流失风险。",
    },
    {
        "key": "biz",
        "name": "商业分析",
        "short": "商业",
        "group": "需求侧",
        "desc": "谁真的会用、值不值得做",
        "stance": "你的角色是商业分析：只关心目标用户是谁、价值假设是否成立、投入产出与验证节奏。",
    },
    {
        "key": "critic",
        "name": "技术挑刺",
        "short": "挑刺",
        "group": "工程侧",
        "desc": "数据一致性、并发、异常路径的坑",
        "stance": "你的角色是技术挑刺：只找数据一致性、并发、异常分支、安全合规这些具体的坑。",
    },
    {
        "key": "arch",
        "name": "架构与方案",
        "short": "架构",
        "group": "工程侧",
        "desc": "模块怎么切、边界在哪、成本多少",
        "stance": "你的角色是架构与方案：只关心模块划分、依赖边界、扩展性与实现成本。",
    },
    {
        "key": "qa",
        "name": "测试工程师",
        "short": "测试",
        "group": "工程侧",
        "desc": "这条需求怎么验、失败长什么样",
        "stance": "你的角色是测试工程师：只关心这条需求怎么验、失败时表现成什么样。"
                  "盯边界值、异常路径、数据不一致和回归范围；说不清验收方式的需求，一律标成不可验。",
    },
    {
        "key": "sec",
        "name": "安全与合规",
        "short": "安全",
        "group": "工程侧",
        "desc": "谁能看谁的数据、上线会不会被叫停",
        "stance": "你的角色是安全与合规：只关心谁能看谁的数据、权限边界、隐私与数据留存，"
                  "以及所在行业的硬性规定。找的是「上线就会被叫停」的问题，不是风格问题。",
    },
    {
        "key": "ops",
        "name": "运维与交付",
        "short": "运维",
        "group": "工程侧",
        "desc": "怎么部署、怎么发现故障、怎么回滚",
        "stance": "你的角色是运维与交付：只关心怎么部署、出问题怎么发现、怎么回滚、每月花多少。"
                  "找的是「上线之后没人敢动」的结构性负担。",
    },
)

# 默认四角色＝作业一规定的口径。旧存档没有 roles 字段时回退到这里，
# 保证「以前能跑的项目现在照样能跑」，不因为新增选择项而全部失效。
DEFAULT_ROLE_KEYS: tuple = ("biz", "ux", "critic", "arch")

_BY_KEY: Dict[str, Dict[str, Any]] = {r["key"]: r for r in ROLE_CATALOG}
_BY_NAME: Dict[str, Dict[str, Any]] = {r["name"]: r for r in ROLE_CATALOG}
_ORDER: Dict[str, int] = {r["key"]: i for i, r in enumerate(ROLE_CATALOG)}


def _as_key(item: Any) -> str:
    """把 key 或中文名都归一成 key；认不出的返回空串。

    旧存档与旧日志里存的是中文名（商业分析），新的落盘写 key（biz）。
    两种都要认，否则一升级，历史讨论记录里的 speaker 全部对不上目录。
    """
    raw = str(item or "").strip()
    if not raw:
        return ""
    if raw in _BY_KEY:
        return raw
    entry = _BY_NAME.get(raw)
    return entry["key"] if entry else ""


def normalize(items: Iterable[Any]) -> List[str]:
    """任意输入 → 合法、去重、按目录顺序排列的 key 列表。"""
    seen: List[str] = []
    for item in items or []:
        key = _as_key(item)
        if key and key not in seen:
            seen.append(key)
    return sorted(seen, key=lambda k: _ORDER[k])


def resolve(items: Sequence[Any] = None) -> List[str]:
    """落盘的 key → 讨论用的角色名（已截到上限）。

    空输入回退默认四角色：调用方大多只想知道「这一轮谁来说话」，
    没选过就该按默认口径走；「必须选过」是产品侧的闸门，由接口层判断，
    不该在这里抛异常——否则离线模板、测试、历史回放全都要先造一份角色表。
    """
    keys = normalize(items or [])
    if not keys:
        keys = list(DEFAULT_ROLE_KEYS)
    return [_BY_KEY[k]["name"] for k in keys[:MAX_ROLES]]


def is_known(name: Any) -> bool:
    return bool(_as_key(name))


def stance_of(name: Any) -> str:
    key = _as_key(name)
    return _BY_KEY[key]["stance"] if key else ""


def name_of(key: Any) -> str:
    k = _as_key(key)
    return _BY_KEY[k]["name"] if k else ""


def default_names() -> List[str]:
    return [_BY_KEY[k]["name"] for k in DEFAULT_ROLE_KEYS]


def default_keys() -> List[str]:
    return list(DEFAULT_ROLE_KEYS)


def clamp_warning(items: Sequence[Any]) -> str:
    """选得过多时的说明，用于回给接口层。没超上限返回空字符串。"""
    keys = normalize(items or [])
    if len(keys) <= MAX_ROLES:
        return ""
    dropped = "、".join(_BY_KEY[k]["name"] for k in keys[MAX_ROLES:])
    return f"最多 {MAX_ROLES} 个讨论角色，已忽略：{dropped}"


def catalog() -> List[Dict[str, Any]]:
    """给前端的可选清单（不含提示词正文——那是后端实现细节）。"""
    return [
        {
            "key": r["key"],
            "name": r["name"],
            "short": r["short"],
            "group": r["group"],
            "desc": r["desc"],
            "default": r["key"] in DEFAULT_ROLE_KEYS,
        }
        for r in ROLE_CATALOG
    ]
