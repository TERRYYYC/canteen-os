import importlib.util
import sys
import unittest
from pathlib import Path

tools = Path(__file__).resolve().parents[2]/'scripts/video-evidence'
sys.path.insert(0,str(tools))
spec=importlib.util.spec_from_file_location('folder',tools/'folder-recipes.py')
folder=importlib.util.module_from_spec(spec)
spec.loader.exec_module(folder)


from asr import bound_final_segment


class FolderImport(unittest.TestCase):
    def test_live_inbox_counts_use_current_source_items_and_not_historical_receipts(self):
        rows=[{'state':'needs_review','candidateSummary':{'status':'needs_review'}},
              {'state':'approved','candidateSummary':{'status':'approved'}},
              {'state':'evidence_ready'}, {'state':'unavailable'}, {'state':'blocked_auth'},
              {'state':'non_recipe'}, {'state':'rejected','candidateSummary':{'status':'rejected'}},
              {'state':'evidence_pending'}]
        self.assertEqual(folder.inbox_counts(rows),dict(recipes=2,sourceOnly=1,unavailable=2,skipped=2,pending=1))
        mixed=[{'state':'rejected','candidateSummary':{'status':'needs_review'}},
               {'state':'approved','candidateSummary':{'status':'rejected'}},
               {'state':'non_recipe','candidateSummary':{'status':'needs_review'}}]
        self.assertEqual(folder.inbox_counts(mixed),dict(recipes=1,sourceOnly=0,unavailable=0,skipped=2,pending=0))

    def test_spoken_music_does_not_hide_simultaneous_recipe_cards(self):
        raw = [
            dict(id='s0',kind='spoken',text='让我们乘着阳光',startMs=0,endMs=2000),
            dict(id='t0',kind='subtitle',text='酱油三勺',startMs=0,endMs=1000),
            dict(id='t1',kind='subtitle',text='老抽两勺',startMs=0,endMs=1000),
            dict(id='t2',kind='subtitle',text='煎炒肉丁',startMs=2500,endMs=2500),
        ]
        self.assertEqual([r['id'] for r in folder.reader_observations(raw)],['s0','t0','t1','t2'])

    def test_last_whisper_token_uses_real_audio_end_and_retains_original(self):
        result = {'segments':[{'start':30, 'end':32}]}
        bound_final_segment(result, 31531)
        self.assertEqual(result['segments'][0], {'start':30, 'end':31.531, 'modelEndSeconds':32})
        result = {'segments':[{'start':30, 'end':38}]}
        bound_final_segment(result, 31531)
        self.assertEqual(result['segments'], [])
        self.assertEqual(result['outsideAudioSegments'][0]['end'], 38)

    def test_padded_whisper_tail_is_archived_outside_usable_evidence(self):
        result = {'segments':[{'start':0,'end':1,'text':'起锅'},
                              {'start':106,'end':110,'text':'小火'},
                              {'start':110,'end':112,'text':'小火'}]}
        bound_final_segment(result, 107878)
        self.assertEqual([r['text'] for r in result['segments']], ['起锅'])
        self.assertEqual([r['end'] for r in result['outsideAudioSegments']], [110,112])

    def test_shared_prefix_does_not_collide_in_long_mixed_capture(self):
        raw = [dict(id=f'{kind}{i}',kind=kind,startMs=i,endMs=i,text='锅')
               for i in range(601) for kind in ('spoken','subtitle')]
        rows=folder.capture_rows(raw)
        self.assertEqual(len(rows),len({r['id'] for r in rows}))

    def test_resume_requires_a_matching_receipt_and_live_state(self):
        rows=[{'contentId':'a','state':'needs_review','candidateSummary':{'candidateId':'saved'}},
              {'contentId':'b','state':'evidence_ready'}, {'contentId':'c','state':'evidence_pending'},
              {'contentId':'d','state':'evidence_ready'}, {'contentId':'e','state':'approved'}]
        prior={'a':{'state':'imported','candidateId':'saved'},'b':{'state':'evidence_only','captureId':'source'},
               'c':{'state':'evidence_only','captureId':'lost'},'d':{'state':'needs_attention'},
               'e':{'state':'existing','previousState':'approved'},'other-folder':{'state':'existing'}}
        self.assertEqual(set(folder.resumable_results(rows,prior)),{'a','b','e'})

    def test_rereading_only_retries_video_evidence_from_another_reader(self):
        rows=[dict(contentId=work,state='evidence_ready') for work in ('old','same','gallery')]
        rows.append(dict(contentId='chef',state='approved',candidateSummary={'candidateId':'saved'}))
        prior={
            'old':dict(state='evidence_only', captureId='c1'),
            'same':dict(state='evidence_only', captureId='c2', readerProfile='p2'),
            'gallery':dict(state='gallery_evidence',captureId='c3'),
            'chef':dict(state='imported',candidateId='saved'),
        }
        self.assertEqual(set(folder.resumable_results(rows,prior,reader_profile='p2')),{'same','gallery','chef'})
        self.assertEqual(set(folder.resumable_results(rows,prior)),set(prior))

    def test_creator_name_and_verb_are_not_recipe_fields(self):
        raw=[{'id':'a','text':'爱摸鱼的七七'}, {'id':'b','text':'沙出水洗一下'}]
        draft={'title':'摸鱼的七七','titleEvidenceIds':['a'],'ingredients':[{'name':'沙','evidenceIds':['b']}],
               'steps':[{'action':'洗一下','evidenceIds':['b']}]}
        defects=folder.audit(draft,raw,author='爱摸鱼的七七')
        self.assertTrue(any('作者' in d for d in defects))
        self.assertTrue(any('单字' in d for d in defects))

    def test_recipe_title_must_be_backed_by_its_own_source(self):
        raw=[dict(id='s1',kind='spoken',text='切成小块',startMs=100,endMs=900)]
        draft=dict(title='鸡肉炒菜',titleEvidenceIds=['s1'],ingredients=[],steps=[])
        self.assertTrue(any('菜名' in d for d in folder.audit(draft,raw)))

    def test_dish_name_disagreement_between_audio_and_caption_needs_reading(self):
        raw=[dict(id='s1',kind='spoken',text='这就是干烧汤鱼',startMs=100,endMs=900),
             dict(id='t1',kind='subtitle',text='“干烧鲳鱼”',startMs=300,endMs=800)]
        draft=dict(title='干烧汤鱼',titleEvidenceIds=['s1'],ingredients=[],steps=[])
        self.assertTrue(any('菜名' in d for d in folder.audit(draft,raw)))
        raw[1]['text']='“干烧汤鱼”'
        self.assertFalse(any('菜名' in d for d in folder.audit(draft,raw)))

    def test_incomplete_model_references_do_not_make_a_complete_recipe(self):
        raw=[{'id':'a','text':'青椒炒肉'}]
        part={'title':'青椒炒肉','titleRefs':['a'],'ingredients':[{'name':'青椒','amount':'','refs':['a']},
              {'name':'牛肉','amount':'','refs':[]}], 'steps':[{'action':'炒肉','refs':['a']}]}
        with self.assertRaisesRegex(ValueError,'食材没有原文'):
            folder.combine(raw,[(part,{'a'})],{'sha256':'a'*64})

    def test_model_quotes_resolve_only_in_their_source_window(self):
        reading = {'titleRefs':['葱油拌面'], 'ingredients':[{'refs':['放入葱花','放入葱花','312']}],
                   'steps':[{'refs':['煮到收汁']}]}
        resolved = folder.resolve_observations(reading, [{'id':'s17','text':'接着放入葱花'},
                                                         {'id':'t12_3','text':'葱油拌面'}])
        self.assertEqual(resolved['titleRefs'], ['t12_3'])
        self.assertEqual(resolved['ingredients'][0]['refs'], ['s17'])
        self.assertEqual(resolved['steps'][0]['refs'], [])

    def test_spoken_frying_and_draining_actions_are_checkable_verbatim(self):
        actions=['起锅烧油','控干水分','用筷子打散面条','用小火慢烘','揭开锅盖','晾凉后盖好']
        raw=[dict(id=str(i),kind='spoken',text=action) for i,action in enumerate(actions)]
        steps=[dict(action=v,evidenceIds=[str(i)]) for i,v in enumerate(actions)]
        self.assertEqual(folder.audit(dict(ingredients=[],steps=steps),raw),[])

    def test_unsupported_cooking_action_stays_out_of_recipe(self):
        raw=[{'id':'s1','text':'谢谢大家收看'}]
        candidate={'ingredients':[{'name':'绿豆面','evidenceIds':['s1']}],
                   'steps':[{'action':'加入绿豆面','evidenceIds':['s1']}]}
        self.assertTrue(folder.audit(candidate,raw))

    def test_matching_captions_and_audio_cannot_create_two_different_ingredients(self):
        raw = [dict(id='s1',kind='spoken',text='放入虾子',startMs=14000,endMs=15200),
               dict(id='t1',kind='subtitle',text='放入皮芽子',startMs=14200,endMs=14800)]
        candidate = {'ingredients':[{'name':'虾子','evidenceIds':['s1']},{'name':'皮芽子','evidenceIds':['t1']}],
                     'steps':[{'action':'放入虾子','evidenceIds':['s1']},{'action':'放入皮芽子','evidenceIds':['t1']}]}
        self.assertTrue(any('口播和字幕' in issue for issue in folder.audit(candidate,raw)))

    def test_background_words_are_not_quantities(self):
        raw=[dict(id='s1',text='放入青椒')]
        part={'title':'青椒','titleRefs':['s1'],'ingredients':[{'name':'青椒','refs':['s1'],'amount':'放入'}],
              'steps':[{'action':'放入青椒','refs':['s1']}]}
        candidate=folder.combine(raw,[(part,{'s1'})],{'sha256':'a'*64})
        self.assertIsNone(candidate['ingredients'][0]['rawQuantity'])

    def test_long_capture_keeps_last_observation(self):
        raw=[dict(id=f't{i}',kind='subtitle',startMs=i*500,endMs=i*500,text=str(i)) for i in range(1300)]
        rows=folder.capture_rows(raw)
        self.assertLessEqual(len(rows),1000)
        self.assertEqual(rows[-1]['endMs'],raw[-1]['endMs'])
        self.assertIn('1299',rows[-1]['text'])


class IngredientUses(unittest.TestCase):
    def quoted(self, lines, claims, actions):
        # Like the actual reader, quote source words instead of supplying observation IDs.
        raw = [dict(id=str(i),kind=kind,startMs=start,endMs=end,text=text)
               for i,(kind,start,end,text) in enumerate(lines)]
        part = dict(title='大蒜',titleRefs=['大蒜'],
                    ingredients=[dict(name='大蒜',amount=amount,refs=[raw[i]['text']]) for amount,i in claims],
                    steps=[dict(action=action,refs=[raw[i]['text']]) for action,i in actions])
        resolved = folder.resolve_observations(part,raw)
        candidate = folder.combine(raw,[(resolved,{r['id'] for r in raw})],{'sha256':'a'*64})
        return candidate,folder.audit(candidate,raw)

    def test_first_unmeasured_ingredient_survives_a_later_separate_dose(self):
        lines = [('spoken',0,1000,'大蒜切末'),('spoken',5000,6500,'另取大蒜五六片炝锅')]
        candidate,issues = self.quoted(lines,[('',0),('五六片',1)],[('大蒜切末',0),('大蒜炝锅',1)])
        self.assertEqual(issues,[])
        self.assertEqual([(r['rawQuantity'],r['quantityState'],r['evidenceIds']) for r in candidate['ingredients']],
                         [(None,'not_stated',['0']),('五六片','stated',['1'])])

    def test_touching_speech_intervals_can_have_separate_additions(self):
        lines = [('spoken',0,1000,'大蒜两瓣切末'),('spoken',1000,2500,'另取大蒜两瓣炝锅')]
        candidate,issues = self.quoted(lines,[('两瓣',0),('两瓣',1)],[('大蒜切末',0),('大蒜炝锅',1)])
        self.assertEqual(issues,[])
        self.assertEqual([(r['rawQuantity'],r['evidenceIds']) for r in candidate['ingredients']],
                         [('两瓣',['0']),('两瓣',['1'])])

    def test_captions_near_the_cut_do_not_join_distinct_spoken_operations(self):
        for second in ('两瓣','三瓣'):
            with self.subTest(second=second):
                first_text,second_text = '大蒜两瓣切末',f'另取大蒜{second}炝锅'
                lines = [('spoken',0,1000,first_text),('subtitle',0,500,first_text),
                         ('spoken',1000,2500,second_text),('subtitle',1500,2000,second_text)]
                candidate,issues = self.quoted(lines,[('两瓣',0),(second,2)],[('大蒜切末',0),('大蒜炝锅',2)])
                self.assertEqual(issues,[])
                self.assertEqual([(r['rawQuantity'],r['evidenceIds']) for r in candidate['ingredients']],
                                 [('两瓣',['0','1']),(second,['2','3'])])

    def test_repeated_doses_in_one_observation_need_review_even_if_equal(self):
        lines = [('spoken',0,4500,'放入大蒜两瓣，炒香后再放入大蒜两瓣')]
        candidate,issues = self.quoted(lines,[('两瓣',0),('两瓣',0)],
                                       [('放入大蒜',0),('炒香',0),('放入大蒜',0)])
        self.assertEqual(issues,['大蒜用量需核对原片'])
        garlic = candidate['ingredients'][0]
        self.assertEqual((garlic['rawQuantity'],garlic['quantityState'],garlic['evidenceIds']),
                         (None,'not_checked',['0']))
        self.assertIn('两瓣',garlic['uncertainty']['text'])

    def test_identical_quoted_additions_keep_the_work_between_them(self):
        for last in ('放入大蒜两瓣','再放入大蒜两瓣'):
            with self.subTest(last=last):
                lines = [('spoken',0,1000,'放入大蒜两瓣'),('spoken',2500,3500,'炒香'),('spoken',5000,7500,last)]
                candidate,issues = self.quoted(lines,[('两瓣',0),('两瓣',2)],
                                               [('放入大蒜',0),('炒香',1),('放入大蒜',2)])
                self.assertEqual(issues,[])
                self.assertEqual([(r['rawQuantity'],r['evidenceIds']) for r in candidate['ingredients']],
                                 [('两瓣',['0']),('两瓣',['2'])])
                self.assertEqual([s['evidenceIds'] for s in candidate['steps']],[['0'],['1'],['2']])

    def test_ambiguous_duplicate_quote_counts_stop_for_review(self):
        lines = [('spoken',0,1000,'放入大蒜两瓣'),('spoken',2500,3500,'炒香'),
                 ('spoken',5000,7500,'放入大蒜两瓣'),('spoken',10000,11000,'放入大蒜两瓣')]
        with self.assertRaisesRegex(ValueError,'重复引句'):
            self.quoted(lines,[('两瓣',0),('两瓣',2)],[('放入大蒜',0),('炒香',1),('放入大蒜',2)])

    def test_repeated_quotes_with_two_channels_still_have_only_two_additions(self):
        lines = [('spoken',0,1000,'放入大蒜两瓣'),('subtitle',100,800,'放入大蒜两瓣'),
                 ('spoken',2500,3500,'炒香'),('spoken',5000,7500,'放入大蒜两瓣'),
                 ('subtitle',5200,7000,'放入大蒜两瓣')]
        candidate,issues = self.quoted(lines,[('两瓣',0),('两瓣',3)],
                                       [('放入大蒜',0),('炒香',2),('放入大蒜',3)])
        self.assertEqual(issues,[])
        self.assertEqual([r['evidenceIds'] for r in candidate['ingredients']],[['0','1'],['3','4']])
        self.assertEqual([s['evidenceIds'] for s in candidate['steps']],[['0','1'],['2'],['3','4']])

    def test_repeated_quote_prefers_the_coincident_speech_even_when_caption_is_listed_first(self):
        lines = [('spoken',0,1000,'放入大蒜两瓣'),('subtitle',1000,2000,'放入大蒜两瓣'),
                 ('spoken',1000,2500,'放入大蒜两瓣')]
        candidate,issues = self.quoted(lines,[('两瓣',0),('两瓣',2)],[('放入大蒜',0),('放入大蒜',2)])
        self.assertEqual(issues,[])
        for field in ('ingredients','steps'):
            self.assertEqual([r['evidenceIds'] for r in candidate[field]],[['0'],['1','2']])

    def test_ginger_amount_in_same_observation_cannot_be_assigned_to_garlic(self):
        lines = [('spoken',0,1000,'大蒜切末，姜15克'),('subtitle',20000,20800,'放入碗中')]
        candidate,issues = self.quoted(lines,[('15克',0)],[('大蒜切末',0),('放入碗中',1)])
        self.assertEqual(issues,['大蒜用量需核对原片'])
        self.assertEqual(candidate['ingredients'][0]['quantityState'],'not_checked')
        self.assertIsNone(candidate['ingredients'][0]['rawQuantity'])

    def test_prefixed_and_quantity_first_spoken_doses_cannot_be_ignored(self):
        for words in ('先把大蒜50克打蓉','取50克大蒜打蓉','先将50克的大蒜打蓉'):
            with self.subTest(words=words):
                lines = [('spoken',0,1000,words),('subtitle',100,1000,'大蒜25克打蓉'),
                         ('subtitle',20000,20800,'放入碗中')]
                candidate,issues = self.quoted(lines,[('25克',1)],[('大蒜打蓉',1),('放入碗中',2)])
                self.assertEqual(issues,['大蒜用量需核对原片'])
                garlic = candidate['ingredients'][0]
                self.assertEqual((garlic['quantityState'],garlic['rawQuantity']),('not_checked',None))
                self.assertEqual(garlic['evidenceIds'],['0','1'])
                self.assertIn('50克',garlic['uncertainty']['text'])

    def test_a_direct_dose_with_modifiers_keeps_its_original_words(self):
        for words,amount in [('先把大蒜约15克切末','约15克'),('先将50克的大蒜切末','50克'),
                             ('取一小把大蒜切末','一小把'),('大蒜少许切末，姜15克','少许')]:
            with self.subTest(words=words):
                lines = [('spoken',0,1000,words),('subtitle',20000,20800,'放入碗中')]
                candidate,issues = self.quoted(lines,[(amount,0)],[('大蒜切末',0),('放入碗中',1)])
                self.assertEqual(issues,[])
                self.assertEqual(candidate['ingredients'][0]['rawQuantity'],amount)

    def test_approximate_dose_on_omitted_channel_requires_a_check(self):
        lines = [('spoken',0,1000,'大蒜50克切末'),('subtitle',100,1000,'大蒜约15克'),
                 ('subtitle',20000,20800,'放入碗中')]
        candidate,issues = self.quoted(lines,[('50克',0)],[('大蒜切末',0),('放入碗中',2)])
        self.assertEqual(issues,['大蒜用量需核对原片'])
        garlic = candidate['ingredients'][0]
        self.assertEqual((garlic['quantityState'],garlic['rawQuantity']),('not_checked',None))
        self.assertEqual(garlic['evidenceIds'],['0','1'])
        self.assertIn('约15克',garlic['uncertainty']['text'])

    def test_punctuation_does_not_hide_a_conflicting_subtitle(self):
        for caption in ('大蒜，15克切末','大蒜（15克）切末'):
            with self.subTest(caption=caption):
                lines = [('spoken',0,1000,'大蒜50克切末'),('subtitle',100,800,caption),
                         ('spoken',5000,6500,'放入碗中')]
                candidate,issues = self.quoted(lines,[('50克',0)],[('大蒜切末',0),('放入碗中',2)])
                self.assertEqual(issues,['大蒜用量需核对原片'])
                garlic = candidate['ingredients'][0]
                self.assertEqual((garlic['rawQuantity'],garlic['quantityState'],garlic['evidenceIds']),
                                 (None,'not_checked',['0','1']))
                self.assertIn('15克',garlic['uncertainty']['text'])
                self.assertIn('50克',garlic['uncertainty']['text'])

    def test_matching_caption_does_not_mask_a_second_reading_of_the_same_speech(self):
        for start in (1500,3100):
            lines = [('spoken',0,3000,'大蒜50克切末'),('subtitle',100,600,'大蒜50克切末'),
                     ('subtitle',start,start+600,'大蒜15克切末'),('spoken',5000,6500,'放入碗中')]
            for cite_dose,cite_step in ((False,False),(True,False),(True,True)):
                with self.subTest(start=start,cite_dose=cite_dose,cite_step=cite_step):
                    claims = [('50克',0)] + ([('15克',2)] if cite_dose else [])
                    actions = [('大蒜切末',0)] + ([('大蒜切末',2)] if cite_step else []) + [('放入碗中',3)]
                    candidate,issues = self.quoted(lines,claims,actions)
                    self.assertEqual(issues,['大蒜用量需核对原片'])
                    garlic, = candidate['ingredients']
                    self.assertEqual((garlic['rawQuantity'],garlic['quantityState'],garlic['evidenceIds']),
                                     (None,'not_checked',['0','1','2']))

    def test_comma_before_a_quantity_first_ingredient_is_not_proof_of_the_previous_dose(self):
        for words,expected in [('大蒜，15克生姜切末',None),('大蒜，15克切末','15克')]:
            with self.subTest(words=words):
                lines = [('spoken',0,1500,words),('spoken',5000,6500,'放入碗中')]
                candidate,issues = self.quoted(lines,[('15克',0)],[('大蒜切末',0),('放入碗中',1)])
                self.assertEqual(issues,[] if expected else ['大蒜用量需核对原片'])
                self.assertEqual(candidate['ingredients'][0]['rawQuantity'],expected)

    def test_blank_model_quantity_cannot_hide_a_later_dose_or_conflict(self):
        for dose,caption in [('五六片',None),('50克','再取大蒜15克炝锅')]:
            with self.subTest(dose=dose,caption=caption):
                lines = [('spoken',0,1000,'大蒜25克切末'),('spoken',5000,6500,f'再取大蒜{dose}炝锅')]
                if caption:
                    lines.append(('subtitle',5100,6400,caption))
                candidate,issues = self.quoted(lines,[('25克',0),('',1)],[('大蒜切末',0),('大蒜炝锅',1)])
                self.assertEqual(issues,['大蒜用量需核对原片'])
                first,second = candidate['ingredients']
                self.assertEqual((first['rawQuantity'],first['evidenceIds']),('25克',['0']))
                self.assertEqual((second['rawQuantity'],second['quantityState']),(None,'not_checked'))
                self.assertEqual(second['evidenceIds'],['1','2'] if caption else ['1'])
                self.assertIn(dose,second['uncertainty']['text'])
                if caption:
                    self.assertIn('15克',second['uncertainty']['text'])

    def combine(self, raw, mentions, actions):
        # Each tuple represents one reader result, not a row that has already been deduplicated.
        part = dict(title='大蒜', titleRefs=[raw[0]['id']],
                    ingredients=[dict(name='大蒜',amount=amount,refs=refs) for amount,refs in mentions],
                    steps=[dict(action=action,refs=[ref]) for action,ref in actions])
        return folder.combine(raw,[(part,{r['id'] for r in raw})],{'sha256':'a'*64})

    def test_two_separate_additions_keep_both_original_amounts_in_time_order(self):
        raw = [dict(id='first',kind='subtitle',text='大蒜25克打蓉',startMs=0,endMs=1200),
               dict(id='last',kind='spoken',text='另取大蒜五六片炝锅',startMs=5000,endMs=7500)]
        candidate = self.combine(raw,[('五六片',['last']),('25克',['first'])],
                                 [('大蒜打蓉','first'),('大蒜炝锅','last')])
        self.assertEqual([(r['name'],r['rawQuantity'],r['evidenceIds']) for r in candidate['ingredients']],
                         [('大蒜','25克',['first']),('大蒜','五六片',['last'])])
        self.assertEqual(folder.audit(candidate,raw),[])

    def test_repeated_step_words_in_separate_additions_keep_each_reference(self):
        raw = [dict(id='a',kind='spoken',text='先加入大蒜两瓣',startMs=1000,endMs=2500),
               dict(id='b',kind='spoken',text='出锅时再加入大蒜两瓣',startMs=15000,endMs=17000)]
        candidate = self.combine(raw,[('两瓣',['a']),('两瓣',['b'])],
                                 [('加入大蒜','a'),('加入大蒜','b')])
        self.assertEqual([r['evidenceIds'] for r in candidate['steps']],[['a'],['b']])
        self.assertEqual([r['rawQuantity'] for r in candidate['ingredients']],['两瓣','两瓣'])

    def test_same_dose_in_audio_caption_and_repeated_model_lines_is_one_use(self):
        raw = [dict(id='s',kind='spoken',text='大蒜 15 克切末',startMs=1000,endMs=2600),
               dict(id='t',kind='subtitle',text='大蒜15克切末',startMs=1200,endMs=2200)]
        mentions = [('15克',['t']),('15克',['t']),('', ['s']),('15 克',['s'])]
        for order in (mentions,mentions[::-1]):
            candidate = self.combine(raw,order,[('切末','s'),('切末','t')])
            self.assertEqual(len(candidate['ingredients']),1)
            garlic = candidate['ingredients'][0]
            self.assertEqual(garlic['rawQuantity'].replace(' ',''),'15克')
            self.assertEqual(set(garlic['evidenceIds']),{'s','t'})
            self.assertEqual(len(candidate['steps']),1)

    def test_conflicting_audio_caption_cannot_choose_a_dose_by_order_or_by_omission(self):
        raw = [dict(id='s',kind='spoken',text='大蒜50克切末',startMs=0,endMs=2000),
               dict(id='t',kind='subtitle',text='大蒜15克',startMs=900,endMs=1200),
               dict(id='p',kind='subtitle',text='切末后放入碗中',startMs=2500,endMs=4000)]
        mentions = [('50克',['s']),('15克',['t'])]
        for order in (mentions,mentions[::-1],mentions[:1],mentions[1:]):
            with self.subTest(order=order):
                candidate = self.combine(raw,order,[('大蒜切末','s'),('放入碗中','p')])
                self.assertEqual(len(candidate['ingredients']),1)
                garlic = candidate['ingredients'][0]
                self.assertIsNone(garlic['rawQuantity'])
                self.assertEqual(garlic['quantityState'],'not_checked')
                self.assertEqual(set(garlic['evidenceIds']),{'s','t'})
                self.assertTrue(any('大蒜' in x and '用量' in x for x in folder.audit(candidate,raw)))

    def test_mismatched_units_without_separate_operations_require_a_check(self):
        raw = [dict(id='a',text='大蒜5克'),dict(id='b',text='大蒜5片')]
        candidate = self.combine(raw,[('5克',['a']),('5片',['b'])],[('切末','a')])
        self.assertEqual(len(candidate['ingredients']),1)
        self.assertEqual(candidate['ingredients'][0]['quantityState'],'not_checked')

    def test_later_ingredient_list_is_not_automatically_an_additional_dose(self):
        raw = [dict(id='a',kind='spoken',text='大蒜25克切末',startMs=0,endMs=900),
               dict(id='b',kind='subtitle',text='大蒜25克',startMs=15000,endMs=16000)]
        candidate = self.combine(raw,[('25克',['a']),('25克',['b'])],[('大蒜切末','a')])
        self.assertEqual(len(candidate['ingredients']),1)

    def test_conflicting_recap_keeps_both_sources_for_review(self):
        lines = [('spoken',0,1000,'大蒜25克切末'),('spoken',2500,3000,'放入碗中'),
                 ('subtitle',5000,6500,'大蒜15克')]
        candidate,issues = self.quoted(lines,[('25克',0),('15克',2)],[('大蒜切末',0),('放入碗中',1)])
        self.assertEqual(issues,['大蒜用量需核对原片'])
        garlic, = candidate['ingredients']
        self.assertEqual((garlic['rawQuantity'],garlic['quantityState'],garlic['evidenceIds']),
                         (None,'not_checked',['0','2']))
        self.assertIn('25克',garlic['uncertainty']['text'])
        self.assertIn('15克',garlic['uncertainty']['text'])

    def test_cooking_the_measured_ingredient_does_not_add_an_unmeasured_dose(self):
        raw = [dict(id='a',kind='spoken',text='大蒜25克切末',startMs=0,endMs=500),
               dict(id='b',kind='spoken',text='大蒜下锅翻炒',startMs=9000,endMs=10500)]
        candidate = self.combine(raw,[('25克',['a']),('',['b'])],
                                 [('大蒜切末','a'),('大蒜下锅翻炒','b')])
        self.assertEqual([r['rawQuantity'] for r in candidate['ingredients']],['25克'])

    def test_adjacent_captions_have_different_timecoded_actions_even_with_a_recap(self):
        raw = [dict(id='a',kind='subtitle',text='大蒜25克打蓉',startMs=0,endMs=1000),
               dict(id='b',kind='subtitle',text='另取大蒜五六片炝锅',startMs=1500,endMs=2300),
               dict(id='c',kind='subtitle',text='大蒜25克',startMs=22000,endMs=22500)]
        candidate = self.combine(raw,[('25克',['a']),('五六片',['b']),('25克',['c'])],
                                 [('大蒜打蓉','a'),('大蒜炝锅','b')])
        self.assertEqual([r['rawQuantity'] for r in candidate['ingredients']],['25克','五六片'])

    def test_cited_action_cannot_hide_dose_conflict_in_simultaneous_caption_line(self):
        raw = [dict(id='s',kind='spoken',text='取50克大蒜切末',startMs=0,endMs=6000),
               dict(id='qty',kind='subtitle',text='大蒜15克',startMs=3500,endMs=6000),
               dict(id='act',kind='subtitle',text='切末，留给主厨',startMs=3500,endMs=6000)]
        candidate = self.combine(raw,[('',['act'])],[('切末','act')])
        garlic = candidate['ingredients'][0]
        self.assertEqual(garlic['quantityState'],'not_checked')
        self.assertEqual(set(garlic['evidenceIds']),{'qty','act','s'})

    def test_unrelated_doses_and_partial_names_do_not_block_a_measured_ingredient(self):
        raw = [dict(id='a',kind='spoken',text='大蒜25克切末',startMs=0,endMs=2500),
               dict(id='b',kind='subtitle',text='腌大蒜50克，青蒜3根',startMs=0,endMs=1800),
               dict(id='c',kind='subtitle',text='酱油30毫升',startMs=500,endMs=2000)]
        candidate = self.combine(raw,[('25克',['a'])],[('大蒜切末','a')])
        self.assertEqual(candidate['ingredients'][0]['rawQuantity'],'25克')
        self.assertEqual(candidate['ingredients'][0]['evidenceIds'],['a'])

    def test_multiple_stated_units_are_preserved_as_written(self):
        raw = [dict(id='a',kind='subtitle',text='大蒜15 g切末',startMs=0,endMs=500),
               dict(id='b',kind='spoken',text='另取大蒜一把切片',startMs=9000,endMs=10500)]
        candidate = self.combine(raw,[('15 g',['a']),('一把',['b'])],
                                 [('切末','a'),('切片','b')])
        self.assertEqual([r['rawQuantity'] for r in candidate['ingredients']],['15 g','一把'])

    def test_reordered_model_mentions_have_identical_results_including_spaces(self):
        raw = [dict(id='s',kind='spoken',text='大蒜 15 克切末',startMs=1000,endMs=2600),
               dict(id='t',kind='subtitle',text='大蒜15克切末',startMs=1200,endMs=2200)]
        inputs = [('15克',['t']),('15 克',['s'])]
        self.assertEqual(self.combine(raw,inputs,[('切末','s')]),self.combine(raw,inputs[::-1],[('切末','s')]))

    def test_overt_approximation_is_not_falsely_marked_as_a_different_dose(self):
        raw = [dict(id='s',kind='spoken',text='大蒜25克左右切末',startMs=0,endMs=1200)]
        candidate = self.combine(raw,[('25克左右',['s'])],[('切末','s')])
        self.assertEqual(candidate['ingredients'][0]['rawQuantity'],'25克左右')

    def test_later_unmeasured_addition_retains_its_unknown_amount(self):
        raw = [dict(id='a',kind='subtitle',text='大蒜25克打蓉',startMs=0,endMs=1800),
               dict(id='b',kind='spoken',text='另取大蒜切片炝锅',startMs=3000,endMs=4500)]
        candidate = self.combine(raw,[('25克',['a']),('',['b'])],[('打蓉','a'),('切片炝锅','b')])
        self.assertEqual([r['rawQuantity'] for r in candidate['ingredients']],['25克',None])
        self.assertEqual(candidate['ingredients'][1]['quantityState'],'not_stated')

    def test_each_dose_and_its_action_can_be_on_two_lines_of_the_same_frame(self):
        raw = [dict(id=k,kind='subtitle',text=text,startMs=t,endMs=t) for k,text,t in
               [('a','大蒜25克',1000),('b','大蒜打蓉',1000),('c','大蒜五六片',3500),('d','大蒜切片',3500)]]
        candidate = self.combine(raw,[('25克',['a']),('五六片',['c'])],[('大蒜打蓉','b'),('大蒜切片','d')])
        self.assertEqual([r['rawQuantity'] for r in candidate['ingredients']],['25克','五六片'])

    def test_an_amount_cannot_be_part_of_a_different_number(self):
        raw = [dict(id='a',kind='spoken',text='大蒜15克切末',startMs=0,endMs=900)]
        candidate = self.combine(raw,[('5克',['a'])],[('大蒜切末','a')])
        self.assertIsNone(candidate['ingredients'][0]['rawQuantity'])
        self.assertEqual(candidate['ingredients'][0]['quantityState'],'not_checked')


if __name__=='__main__':
    unittest.main()
