"""Canonical reads for existing public DBR/DBM views after A-SCR partitioning."""

MANUAL_OVERRIDE = "manual_chart_lamp_override"
_SCORE_COLUMNS = ("id song_key style difficulty dj_level score score_rate miss_count "
                  "pgreat great good bad poor fast slow combo_break play_options played_at image_path "
                  "battle_type mirror_type mirror_desc has_ascr user_id source").split()
_LAMP_COLUMNS = "true_lamp clear_lamp displayed_lamp lamp_reason".split()

def lamp_rank_sql(column):
    val=f"UPPER(REPLACE(REPLACE(COALESCE({column},''), '_','-'), ' ','-'))"
    mapping={
        7:("FC","F-COMBO","FULL-COMBO","FULLCOMBO"),
        6:("EXH","EXH-CLEAR","EX-HARD","EX-HARD-CLEAR"),
        5:("H-CLEAR","HARD","HARD-CLEAR"),
        4:("CLEAR","NORMAL","NORMAL-CLEAR"),
        3:("E-CLEAR","EASY","EASY-CLEAR"),
        2:("A-CLEAR","ASSIST","ASSIST-CLEAR"),
        1:("FAILED","FAIL"),
    }
    return "CASE "+" ".join(f"WHEN {val} IN ({','.join(map(repr,names))}) THEN {rank}" for rank,names in mapping.items())+" ELSE 0 END"

def ensure_normal_score_view(conn):
    details=", ".join(_SCORE_COLUMNS)
    lamps=", ".join(_LAMP_COLUMNS)
    lamp_pick=", ".join(f"FIRST_VALUE({id}) OVER lamp_order AS {id}" for id in _LAMP_COLUMNS)
    key="user_id,song_key,style,difficulty,battle_type"
    rank=lamp_rank_sql("COALESCE(true_lamp,clear_lamp)")
    conn.execute(f"""
    CREATE VIEW IF NOT EXISTS scores_normal_view AS
    WITH chosen AS (
       SELECT {details},true_lamp AS score_true_lamp,
              {lamp_pick},
              FIRST_VALUE(has_ascr) OVER lamp_order AS lamp_has_ascr,
              FIRST_VALUE(id) OVER lamp_order AS lamp_score_id,
              FIRST_VALUE((COALESCE(lamp_reason,'')='{MANUAL_OVERRIDE}' AND COALESCE(source,'')='manual' AND score IS NULL)) OVER lamp_order AS lamp_manual_override,
              COUNT(*) OVER (PARTITION BY {key}) AS partition_count,
              ROW_NUMBER() OVER (PARTITION BY {key} ORDER BY
                    CASE WHEN (COALESCE(lamp_reason,'') = '{MANUAL_OVERRIDE}' AND COALESCE(source,'')='manual' AND score IS NULL) THEN 1 ELSE 0 END,
                    COALESCE(score,0) DESC,id DESC) AS ex_pos
       FROM scores
       WINDOW lamp_order AS (PARTITION BY {key} ORDER BY
                    CASE WHEN (COALESCE(lamp_reason,'') = '{MANUAL_OVERRIDE}' AND COALESCE(source,'')='manual' AND score IS NULL) THEN 0 ELSE 1 END,
                    {rank} DESC,id DESC)
    )
    SELECT {details}, {lamps}, score_true_lamp,lamp_has_ascr,lamp_score_id,partition_count
      FROM chosen
     WHERE ex_pos=1 AND NOT (lamp_manual_override AND true_lamp='NO_PLAY')
    """)
