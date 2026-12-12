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


if __name__=='__main__':
    unittest.main()
